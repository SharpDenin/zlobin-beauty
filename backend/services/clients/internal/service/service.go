package service

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/entitlement"
	"github.com/zlobin/zlobin-beauty/backend/shared/ids"
)

type Service struct {
	store             *store.Store
	internalToken     string
	organizationsURL  string
	bookingURL        string
	identityURL       string
	communicationsURL string
	marketplaceURL    string
	httpClient        *http.Client
	now               func() time.Time
}

func New(st *store.Store, internalToken string) *Service {
	return &Service{store: st, internalToken: internalToken, httpClient: &http.Client{Timeout: 4 * time.Second}, now: time.Now}
}

func (s *Service) WithMarketplace(url string) *Service {
	s.marketplaceURL = strings.TrimRight(url, "/")
	return s
}

func (s *Service) WithOrganizations(url string) *Service {
	s.organizationsURL = strings.TrimRight(url, "/")
	return s
}

func (s *Service) WithBooking(url string) *Service {
	s.bookingURL = strings.TrimRight(url, "/")
	return s
}

func (s *Service) WithIdentity(url string) *Service {
	s.identityURL = strings.TrimRight(url, "/")
	return s
}

func (s *Service) CheckInternal(token string) error {
	if s.internalToken == "" || token != s.internalToken {
		return apperr.Unauthorized("invalid internal token")
	}
	return nil
}

type FromAppointmentInput struct {
	AppointmentID  uuid.UUID
	OrganizationID uuid.UUID
	MasterUserID   uuid.UUID
	ClientUserID   uuid.UUID
	ServiceName    string
	PriceMinor     int64
	Currency       string
	StartedAt      time.Time
	CompletedAt    time.Time
	DisplayName    string
	Phone          *string
	Email          *string
}

func (s *Service) FromAppointment(ctx context.Context, in FromAppointmentInput) (*domain.ClientCard, error) {
	if in.AppointmentID == uuid.Nil || in.OrganizationID == uuid.Nil || in.MasterUserID == uuid.Nil || in.ClientUserID == uuid.Nil {
		return nil, apperr.Validation("appointment_id, organization_id, master_user_id and client_user_id are required")
	}
	name := strings.TrimSpace(in.ServiceName)
	if name == "" {
		return nil, apperr.Validation("service_name is required")
	}
	currency := strings.TrimSpace(in.Currency)
	if currency == "" {
		currency = "RUB"
	}
	display := strings.TrimSpace(in.DisplayName)
	if display == "" {
		display = "Клиент"
	}
	if in.StartedAt.IsZero() || in.CompletedAt.IsZero() {
		return nil, apperr.Validation("started_at and completed_at are required")
	}
	now := s.now().UTC()
	card := domain.ClientCard{
		ID: ids.New(), OrganizationID: in.OrganizationID, UserID: in.ClientUserID,
		DisplayName: display, Phone: in.Phone, Email: in.Email, Preferences: "", CreatedAt: now, UpdatedAt: now,
	}
	visit := domain.Visit{
		ID: ids.New(), AppointmentID: in.AppointmentID, OrganizationID: in.OrganizationID,
		MasterUserID: in.MasterUserID, ServiceName: name, PriceMinor: in.PriceMinor, Currency: currency,
		StartedAt: in.StartedAt.UTC(), CompletedAt: in.CompletedAt.UTC(), CreatedAt: now,
	}
	outCard, _, _, err := s.store.UpsertCardAndVisit(ctx, card, visit)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return outCard, nil
}

func (s *Service) ensureAccess(ctx context.Context, card *domain.ClientCard, actor uuid.UUID) error {
	if card.UserID == actor {
		return nil
	}
	if s.membershipHas(ctx, card.OrganizationID, actor, "owner", "admin") {
		return nil
	}
	ok, err := s.store.MasterHasVisitOnCard(ctx, card.ID, actor)
	if err != nil {
		return apperr.Internal(err)
	}
	if ok {
		return nil
	}
	granted, err := s.store.MasterHasCardGrant(ctx, card.ID, actor)
	if err != nil {
		return apperr.Internal(err)
	}
	if !granted {
		return apperr.Forbidden("access denied")
	}
	return nil
}

// EnsureCardForMaster creates/returns the org client card and grants the master read access
// before the first completed visit (appointment confirm flow).
func (s *Service) EnsureCardForMaster(ctx context.Context, orgID, clientUserID, masterUserID uuid.UUID, displayName string, phone, email *string) (*domain.ClientCard, error) {
	if orgID == uuid.Nil || clientUserID == uuid.Nil || masterUserID == uuid.Nil {
		return nil, apperr.Validation("organization_id, client_user_id and master_user_id are required")
	}
	if clientUserID == masterUserID {
		return nil, apperr.Validation("master and client must differ")
	}
	card, err := s.store.EnsureClientCard(ctx, orgID, clientUserID, displayName, phone, email)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if card == nil {
		return nil, apperr.Internal(errors.New("client card missing after ensure"))
	}
	if err := s.store.GrantMasterCardAccess(ctx, card.ID, masterUserID, s.now().UTC()); err != nil {
		return nil, apperr.Internal(err)
	}
	return card, nil
}

func (s *Service) GetCard(ctx context.Context, id, actor uuid.UUID) (*domain.ClientCard, error) {
	card, err := s.store.GetCard(ctx, id)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if card == nil {
		return nil, apperr.NotFound("client not found")
	}
	if err := s.ensureAccess(ctx, card, actor); err != nil {
		return nil, err
	}
	return card, nil
}

// ListMine returns the client's own card(s) plus any cards the caller has
// served as a master, optionally filtered to a single organization and segment.
func (s *Service) ListMine(ctx context.Context, actor uuid.UUID, orgID *uuid.UUID, segment string) ([]domain.ClientCardListItem, error) {
	own, err := s.store.ListCardsForUser(ctx, actor)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	served, err := s.store.ListCardsForMaster(ctx, actor, orgID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	seen := make(map[uuid.UUID]struct{}, len(own)+len(served))
	cards := make([]domain.ClientCard, 0, len(own)+len(served))
	for _, c := range own {
		if orgID != nil && c.OrganizationID != *orgID {
			continue
		}
		if _, ok := seen[c.ID]; ok {
			continue
		}
		seen[c.ID] = struct{}{}
		cards = append(cards, c)
	}
	for _, c := range served {
		if _, ok := seen[c.ID]; ok {
			continue
		}
		seen[c.ID] = struct{}{}
		cards = append(cards, c)
	}
	items, err := s.summarizeCards(ctx, cards, nil, segment)
	if err != nil {
		return nil, err
	}
	visibility := make(map[uuid.UUID]bool)
	for i := range items {
		card := &items[i].Card
		if card.UserID == actor {
			continue
		}
		visible, checked := visibility[card.OrganizationID]
		if !checked {
			visible = s.canSeeOrgContacts(ctx, actor, card.OrganizationID)
			visibility[card.OrganizationID] = visible
		}
		if !visible {
			hideCardContacts(card)
		}
	}
	return items, nil
}

func (s *Service) summarizeCards(ctx context.Context, cards []domain.ClientCard, appointmentIDs []uuid.UUID, segment string) ([]domain.ClientCardListItem, error) {
	ids := make([]uuid.UUID, 0, len(cards))
	for _, c := range cards {
		ids = append(ids, c.ID)
	}
	stats, err := s.store.VisitStatsForCards(ctx, ids, appointmentIDs)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	now := s.now().UTC()
	segment = strings.TrimSpace(strings.ToLower(segment))
	out := make([]domain.ClientCardListItem, 0, len(cards))
	for _, c := range cards {
		st := stats[c.ID]
		item := domain.ClientCardListItem{
			Card: c, VisitCount: st.VisitCount, FirstVisitAt: st.FirstVisitAt, LastVisitAt: st.LastVisitAt,
			Segment: classifySegment(st, now),
		}
		if segment != "" && item.Segment != segment {
			continue
		}
		out = append(out, item)
	}
	return out, nil
}

func classifySegment(st store.VisitStats, now time.Time) string {
	if st.VisitCount == 0 || st.LastVisitAt == nil {
		return "unknown"
	}
	if st.FirstVisitAt != nil && now.Sub(*st.FirstVisitAt) <= 30*24*time.Hour {
		return "new"
	}
	if now.Sub(*st.LastVisitAt) <= 90*24*time.Hour {
		return "active"
	}
	return "lapsed"
}

func (s *Service) ByAppointment(ctx context.Context, appointmentID, actor uuid.UUID) (*domain.ClientCard, error) {
	visit, err := s.store.GetVisitByAppointment(ctx, appointmentID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if visit == nil {
		return nil, apperr.NotFound("client card not found for appointment")
	}
	card, err := s.store.GetCard(ctx, visit.ClientCardID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if card == nil {
		return nil, apperr.NotFound("client card not found for appointment")
	}
	if card.UserID != actor && visit.MasterUserID != actor {
		return nil, apperr.Forbidden("access denied")
	}
	return card, nil
}

func (s *Service) ListVisits(ctx context.Context, cardID, actor uuid.UUID) ([]domain.Visit, error) {
	if _, err := s.GetCard(ctx, cardID, actor); err != nil {
		return nil, err
	}
	items, err := s.store.ListVisits(ctx, cardID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if items == nil {
		items = []domain.Visit{}
	}
	return items, nil
}

func (s *Service) ListNotes(ctx context.Context, cardID, actor uuid.UUID) ([]domain.VisitNoteView, error) {
	if _, err := s.GetCard(ctx, cardID, actor); err != nil {
		return nil, err
	}
	items, err := s.store.ListNotesForCard(ctx, cardID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if items == nil {
		items = []domain.VisitNoteView{}
	}
	return items, nil
}

// PatchCard updates the shared CRM profile. Clients may edit personal fields;
// masters with card access may edit clinical / loyalty annotations.
func (s *Service) PatchCard(ctx context.Context, cardID, actor uuid.UUID, in domain.PatchClientCardInput) (*domain.ClientCard, error) {
	card, err := s.GetCard(ctx, cardID, actor)
	if err != nil {
		return nil, err
	}
	isOwner := card.UserID == actor
	privileged := s.membershipHas(ctx, card.OrganizationID, actor, "owner", "admin")
	served, _ := s.store.MasterHasVisitOnCard(ctx, cardID, actor)
	granted, _ := s.store.MasterHasCardGrant(ctx, cardID, actor)
	isMasterEditor := privileged || served || granted

	if !isOwner && !isMasterEditor {
		return nil, apperr.Forbidden("no access")
	}

	if in.DisplayName != nil && (isOwner || isMasterEditor) {
		name := strings.TrimSpace(*in.DisplayName)
		if name != "" {
			card.DisplayName = name
		}
	}
	if in.Phone != nil && (isOwner || isMasterEditor) {
		v := strings.TrimSpace(*in.Phone)
		if v == "" {
			card.Phone = nil
		} else {
			card.Phone = &v
		}
	}
	if in.Email != nil && (isOwner || isMasterEditor) {
		v := strings.TrimSpace(*in.Email)
		if v == "" {
			card.Email = nil
		} else {
			card.Email = &v
		}
	}
	if in.Preferences != nil && (isOwner || isMasterEditor) {
		card.Preferences = strings.TrimSpace(*in.Preferences)
	}
	if in.ClearPhoto && (isOwner || isMasterEditor) {
		card.PhotoMediaID = nil
	} else if in.PhotoMediaID != nil && (isOwner || isMasterEditor) {
		card.PhotoMediaID = in.PhotoMediaID
	}
	if in.ClearBirthDate && (isOwner || isMasterEditor) {
		card.BirthDate = nil
	} else if in.BirthDate != nil && (isOwner || isMasterEditor) {
		card.BirthDate = in.BirthDate
	}
	// Allergies: client-owned sensitive field; masters may view via GetCard but not edit.
	if in.Allergies != nil {
		if !isOwner {
			return nil, apperr.Forbidden("only the client can edit allergies")
		}
		card.Allergies = strings.TrimSpace(*in.Allergies)
	}

	// Clinical / loyalty annotations: masters (and org staff) only.
	if isMasterEditor {
		if in.LoyaltyStatus != nil {
			card.LoyaltyStatus = strings.TrimSpace(*in.LoyaltyStatus)
		}
		if in.SkinType != nil {
			card.SkinType = strings.TrimSpace(*in.SkinType)
		}
		if in.SkinFeatures != nil {
			card.SkinFeatures = strings.TrimSpace(*in.SkinFeatures)
		}
		if in.GeneralNotes != nil {
			card.GeneralNotes = strings.TrimSpace(*in.GeneralNotes)
		}
		if in.SkinPhotoMediaIDs != nil {
			if !json.Valid(in.SkinPhotoMediaIDs) {
				return nil, apperr.Validation("skin_photo_media_ids must be valid json")
			}
			card.SkinPhotoMediaIDs = in.SkinPhotoMediaIDs
		}
	} else if in.LoyaltyStatus != nil || in.SkinType != nil || in.SkinFeatures != nil ||
		in.GeneralNotes != nil || in.SkinPhotoMediaIDs != nil {
		return nil, apperr.Forbidden("only master can edit clinical card fields")
	}

	card.UpdatedAt = s.now().UTC()
	out, err := s.store.UpdateCardProfile(ctx, *card)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if out == nil {
		return nil, apperr.NotFound("client card not found")
	}
	return out, nil
}

func (s *Service) AddNote(ctx context.Context, cardID, actor, visitID uuid.UUID, body string) error {
	body = strings.TrimSpace(body)
	if body == "" {
		return apperr.Validation("body is required")
	}
	if _, err := s.GetCard(ctx, cardID, actor); err != nil {
		return err
	}
	visit, err := s.store.GetVisit(ctx, visitID)
	if err != nil {
		return apperr.Internal(err)
	}
	if visit == nil || visit.ClientCardID != cardID {
		return apperr.NotFound("visit not found")
	}
	if visit.MasterUserID != actor {
		return apperr.Forbidden("only visit master can add notes")
	}
	return wrap(s.store.CreateNote(ctx, domain.VisitNote{
		ID: ids.New(), VisitID: visitID, AuthorUserID: actor, Body: body, CreatedAt: s.now().UTC(),
	}))
}

// Older recipes use free-text entries or a label and an amount. Newer visits
// store a structured dose. Both forms must be safe to render and match to stock.
func validFormulaComponents(raw json.RawMessage) bool {
	var parts []any
	if err := json.Unmarshal(raw, &parts); err != nil || parts == nil {
		return false
	}
	for _, part := range parts {
		switch v := part.(type) {
		case string:
			if strings.TrimSpace(v) == "" {
				return false
			}
		case map[string]any:
			named := false
			for _, key := range []string{"name", "label", "code", "product_id", "brand", "unit", "proportion"} {
				value, exists := v[key]
				if !exists {
					continue
				}
				text, ok := value.(string)
				if !ok {
					return false
				}
				if key == "product_id" && text != "" {
					if id, err := uuid.Parse(text); err != nil || id == uuid.Nil {
						return false
					}
				}
				if (key == "label" || key == "name" || key == "code" || key == "product_id") && strings.TrimSpace(text) != "" {
					named = true
				}
			}
			if !named {
				return false
			}
			for _, key := range []string{"qty", "grams", "amount"} {
				switch v[key].(type) {
				case nil, string, float64:
				default:
					return false
				}
			}
		default:
			return false
		}
	}
	return true
}

func (s *Service) AddFormula(ctx context.Context, cardID, actor uuid.UUID, name, brand string, components json.RawMessage, oxidizer, ratio, comment string, visitID *uuid.UUID, omitFormula bool) (*domain.ColorFormula, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, apperr.Validation("name is required")
	}
	card, err := s.GetCard(ctx, cardID, actor)
	if err != nil {
		return nil, err
	}
	if actor == uuid.Nil || card.UserID == actor {
		return nil, apperr.Forbidden("clients cannot add formulas to their own card")
	}
	if omitFormula {
		snap, err := s.entitlementSnapshot(ctx, actor)
		if err != nil || !entitlement.CanOmitFormula(snap) {
			return nil, apperr.Forbidden("omit_formula requires an active paid plan")
		}
	}
	if visitID != nil {
		visit, err := s.store.GetVisit(ctx, *visitID)
		if err != nil {
			return nil, apperr.Internal(err)
		}
		if visit == nil || visit.ClientCardID != cardID {
			return nil, apperr.Validation("visit_id does not belong to this card")
		}
		if visit.MasterUserID != actor {
			return nil, apperr.Forbidden("only the assigned master can record this visit's formula")
		}
	}
	if len(components) == 0 {
		components = json.RawMessage("[]")
	} else if !validFormulaComponents(components) {
		return nil, apperr.Validation("invalid formula components")
	}
	f := domain.ColorFormula{
		ID: ids.New(), ClientCardID: cardID, VisitID: visitID, Name: name, Brand: strings.TrimSpace(brand),
		Components: components, Oxidizer: strings.TrimSpace(oxidizer), Ratio: strings.TrimSpace(ratio),
		Comment: strings.TrimSpace(comment), CreatedBy: actor, CreatedAt: s.now().UTC(), OmitFormula: omitFormula,
	}
	if err := s.store.CreateFormula(ctx, f); err != nil {
		return nil, apperr.Internal(err)
	}
	return &f, nil
}

// A preference belongs to the client. A newer composition starts unchecked.
func (s *Service) SetFormulaRepeat(ctx context.Context, cardID, actor, formulaID uuid.UUID, requested bool) error {
	card, err := s.GetCard(ctx, cardID, actor)
	if err != nil {
		return err
	}
	if actor == uuid.Nil || card.UserID != actor {
		return apperr.Forbidden("only the client can request a repeat")
	}
	ok, err := s.store.SetFormulaRepeat(ctx, cardID, actor, formulaID, requested)
	if err != nil {
		return apperr.Internal(err)
	}
	if !ok {
		return apperr.Validation("Обновите карточку и выберите последний состав")
	}
	return nil
}

func (s *Service) ListFormulas(ctx context.Context, cardID, actor uuid.UUID) ([]domain.ColorFormula, error) {
	card, err := s.GetCard(ctx, cardID, actor)
	if err != nil {
		return nil, err
	}
	items, err := s.store.ListFormulas(ctx, cardID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if items == nil {
		items = []domain.ColorFormula{}
	}
	snap, _ := s.entitlementSnapshot(ctx, actor)
	privileged := s.membershipHas(ctx, card.OrganizationID, actor, "owner", "admin")
	out := make([]domain.ColorFormula, 0, len(items))
	for i, f := range items {
		f.RepeatRequested = i == 0 && f.RepeatRequested
		isOwner := f.CreatedBy == actor || privileged
		isClient := card.UserID == actor
		vis := entitlement.VisitTechnicalView(isOwner, isClient, false, f.OmitFormula, snap.IsPremium())
		out = append(out, redactColorFormula(f, vis.RevealFormula))
	}
	return out, nil
}

func redactColorFormula(f domain.ColorFormula, revealFormula bool) domain.ColorFormula {
	if revealFormula {
		return f
	}
	f.Name = ""
	f.Brand = ""
	f.Components = json.RawMessage("[]")
	f.Oxidizer = ""
	f.Ratio = ""
	f.Comment = ""
	f.Redacted = true
	return f
}

func (s *Service) SetConsent(ctx context.Context, cardID, actor uuid.UUID, consentType string, granted bool) error {
	card, err := s.store.GetCard(ctx, cardID)
	if err != nil {
		return apperr.Internal(err)
	}
	if card == nil {
		return apperr.NotFound("client not found")
	}
	if card.UserID != actor {
		return apperr.Forbidden("only client can update consents")
	}
	consentType = strings.TrimSpace(consentType)
	if consentType == "" {
		return apperr.Validation("consent_type is required")
	}
	_, err = s.store.UpsertConsent(ctx, domain.Consent{
		ID: ids.New(), ClientCardID: cardID, ConsentType: consentType, Granted: granted, CreatedAt: s.now().UTC(),
	})
	return wrap(err)
}

func wrap(err error) error {
	if err != nil {
		return apperr.Internal(err)
	}
	return nil
}

func (s *Service) ApplyContactPolicy(ctx context.Context, actor uuid.UUID, card *domain.ClientCard) {
	if card == nil || card.UserID == actor || s.canSeeOrgContacts(ctx, actor, card.OrganizationID) {
		return
	}
	hideCardContacts(card)
}

func (s *Service) canSeeOrgContacts(ctx context.Context, actor, orgID uuid.UUID) bool {
	// Identity role claims do not grant contact access in a different salon.
	return s.membershipHas(ctx, orgID, actor, "owner", "admin") || s.mastersSeeContacts(ctx, orgID)
}

func hideCardContacts(card *domain.ClientCard) {
	card.Phone = nil
	card.Email = nil
	card.ContactsHidden = true
}

func (s *Service) membershipHas(ctx context.Context, orgID, userID uuid.UUID, roles ...string) bool {
	if s.organizationsURL == "" || s.internalToken == "" {
		return false
	}
	q := url.Values{}
	q.Set("organization_id", orgID.String())
	q.Set("user_id", userID.String())
	for _, role := range roles {
		q.Add("role", role)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.organizationsURL+"/v1/internal/memberships/check?"+q.Encode(), nil)
	if err != nil {
		return false
	}
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode >= 300 {
		return false
	}
	var out struct {
		Active bool `json:"active"`
	}
	if json.Unmarshal(body, &out) != nil {
		return false
	}
	return out.Active
}

func (s *Service) mastersSeeContacts(ctx context.Context, orgID uuid.UUID) bool {
	if s.organizationsURL == "" || s.internalToken == "" {
		return false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.organizationsURL+"/v1/internal/organizations/"+orgID.String()+"/contact-policy", nil)
	if err != nil {
		return false
	}
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var out struct {
		MastersSeeClientContacts bool `json:"masters_see_client_contacts"`
	}
	if json.Unmarshal(body, &out) != nil {
		return false
	}
	return out.MastersSeeClientContacts
}

func (s *Service) entitlementSnapshot(ctx context.Context, userID uuid.UUID) (entitlement.Snapshot, error) {
	if s.identityURL == "" || s.internalToken == "" {
		return entitlement.Snapshot{EffectivePlan: entitlement.PlanFree}, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.identityURL+"/v1/internal/entitlements/"+userID.String(), nil)
	if err != nil {
		return entitlement.Snapshot{}, err
	}
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return entitlement.Snapshot{}, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode >= 300 {
		return entitlement.Snapshot{EffectivePlan: entitlement.PlanFree}, nil
	}
	var snap entitlement.Snapshot
	if err := json.Unmarshal(body, &snap); err != nil {
		return entitlement.Snapshot{}, err
	}
	return snap, nil
}

type InternalFormulaInput struct {
	AppointmentID uuid.UUID
	MasterUserID  uuid.UUID
	Name          string
	Brand         string
	Components    json.RawMessage
	Oxidizer      string
	Ratio         string
	Comment       string
	OmitFormula   bool
}

func (s *Service) InternalUpsertFormula(ctx context.Context, in InternalFormulaInput) (*domain.ColorFormula, error) {
	visit, err := s.store.GetVisitByAppointment(ctx, in.AppointmentID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if visit == nil {
		return nil, apperr.NotFound("visit not found for appointment")
	}
	if in.MasterUserID != uuid.Nil && visit.MasterUserID != in.MasterUserID {
		return nil, apperr.Forbidden("formula master mismatch")
	}
	return s.AddFormula(ctx, visit.ClientCardID, visit.MasterUserID, in.Name, in.Brand, in.Components, in.Oxidizer, in.Ratio, in.Comment, &visit.ID, in.OmitFormula)
}

func (s *Service) CreateDispute(ctx context.Context, cardID, actor uuid.UUID, fieldKey, comment string) (*domain.CardDispute, bool, error) {
	card, err := s.GetCard(ctx, cardID, actor)
	if err != nil {
		return nil, false, err
	}
	fieldKey = strings.TrimSpace(fieldKey)
	if !domain.AllowedDisputeField(fieldKey) {
		return nil, false, apperr.Validation("unsupported dispute field")
	}
	now := s.now().UTC()
	meta, _ := json.Marshal(map[string]any{
		"display_name": card.DisplayName,
		"phone":        card.Phone,
		"email":        card.Email,
		"preferences":  card.Preferences,
		"field_key":    fieldKey,
	})
	d := domain.CardDispute{
		ID: ids.New(), ClientCardID: cardID, ReporterUserID: actor, FieldKey: fieldKey,
		Comment: strings.TrimSpace(comment), Status: domain.DisputeOpen, CreatedAt: now,
	}
	ev := domain.DisputeEvent{
		ID: ids.New(), ActorUserID: actor, Action: "created", ToStatus: domain.DisputeOpen, Meta: meta, CreatedAt: now,
	}
	out, already, err := s.store.CreateDispute(ctx, d, ev)
	if err != nil {
		return nil, false, apperr.Internal(err)
	}
	return out, already, nil
}

func (s *Service) ListDisputes(ctx context.Context, cardID, actor uuid.UUID) ([]domain.CardDispute, error) {
	if _, err := s.GetCard(ctx, cardID, actor); err != nil {
		return nil, err
	}
	items, err := s.store.ListDisputes(ctx, cardID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return items, nil
}

func (s *Service) ResolveDispute(ctx context.Context, disputeID, actor uuid.UUID, status string) (*domain.CardDispute, error) {
	d, err := s.store.GetDispute(ctx, disputeID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if d == nil {
		return nil, apperr.NotFound("dispute not found")
	}
	if d.Status != domain.DisputeOpen {
		return nil, apperr.Conflict("dispute is not open")
	}
	card, err := s.store.GetCard(ctx, d.ClientCardID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if card == nil {
		return nil, apperr.NotFound("client not found")
	}
	if !s.membershipHas(ctx, card.OrganizationID, actor, "owner", "admin") {
		return nil, apperr.Forbidden("only organization owner or admin can resolve a dispute")
	}
	status = strings.TrimSpace(status)
	if status != domain.DisputeResolved && status != domain.DisputeRejected {
		return nil, apperr.Validation("status must be resolved or rejected")
	}
	now := s.now().UTC()
	from := d.Status
	d.Status = status
	d.ResolvedAt = &now
	d.ResolvedBy = &actor
	if err := s.store.ResolveDispute(ctx, *d, domain.DisputeEvent{
		ActorUserID: actor, Action: "status." + status, FromStatus: &from, ToStatus: status, CreatedAt: now,
	}); err != nil {
		return nil, apperr.Internal(err)
	}
	return d, nil
}
