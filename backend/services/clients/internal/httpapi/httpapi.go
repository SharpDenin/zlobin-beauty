package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/service"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/httpx"
)

type API struct {
	svc  *service.Service
	log  *slog.Logger
	gate httpx.AccessGate
}

func New(svc *service.Service, log *slog.Logger) *API { return &API{svc: svc, log: log} }

func (a *API) WithAccessGate(gate httpx.AccessGate) *API {
	a.gate = gate
	return a
}

func (a *API) Routes(mux *http.ServeMux, jwtSecret string) {
	auth := httpx.BearerAuthGated(jwtSecret, a.gate)
	mux.HandleFunc("POST /v1/internal/visits/from-appointment", a.fromAppointment)
	mux.HandleFunc("POST /v1/internal/client-cards/ensure", a.ensureCardInternal)
	mux.HandleFunc("POST /v1/internal/formulas", a.internalFormula)
	// Literal prefixes avoid ServeMux conflicts between "{id}/visits" and "by-appointment/{id}".
	mux.Handle("GET /v1/clients/mine", auth(http.HandlerFunc(a.mine)))
	mux.Handle("GET /v1/clients/directory", auth(http.HandlerFunc(a.directory)))
	mux.Handle("GET /v1/clients/appointment/{appointmentID}", auth(http.HandlerFunc(a.byAppointment)))
	mux.Handle("GET /v1/clients/id/{id}", auth(http.HandlerFunc(a.getCard)))
	mux.Handle("PATCH /v1/clients/id/{id}", auth(http.HandlerFunc(a.patchCard)))
	mux.Handle("GET /v1/clients/id/{id}/visits", auth(http.HandlerFunc(a.visits)))
	mux.Handle("GET /v1/clients/id/{id}/notes", auth(http.HandlerFunc(a.listNotes)))
	mux.Handle("POST /v1/clients/id/{id}/notes", auth(http.HandlerFunc(a.addNote)))
	mux.Handle("POST /v1/clients/id/{id}/formulas", auth(http.HandlerFunc(a.addFormula)))
	mux.Handle("GET /v1/clients/id/{id}/formulas", auth(http.HandlerFunc(a.formulas)))
	mux.Handle("PUT /v1/clients/id/{id}/formulas/{formulaID}/repeat", auth(http.HandlerFunc(a.setFormulaRepeat)))
	mux.Handle("GET /v1/clients/id/{id}/consultations", auth(http.HandlerFunc(a.listCardConsultations)))
	mux.Handle("POST /v1/clients/id/{id}/consents", auth(http.HandlerFunc(a.consent)))
	mux.Handle("GET /v1/clients/id/{id}/disputes", auth(http.HandlerFunc(a.listDisputes)))
	mux.Handle("POST /v1/clients/id/{id}/disputes", auth(http.HandlerFunc(a.createDispute)))
	mux.Handle("POST /v1/clients/disputes/{disputeID}/resolve", auth(http.HandlerFunc(a.resolveDispute)))
	mux.Handle("GET /v1/me/model-preferences", auth(http.HandlerFunc(a.getModelPrefs)))
	mux.Handle("PATCH /v1/me/model-preferences", auth(http.HandlerFunc(a.patchModelPrefs)))
	a.registerConsultationRoutes(mux, auth)
	a.registerAdminRoutes(mux, auth)
	a.registerInviteRoutes(mux, auth)
	mux.HandleFunc("GET /v1/internal/model-preferences/matches", a.matchModelPrefs)
	mux.HandleFunc("GET /v1/internal/model-preferences/{userID}", a.getModelPrefsInternal)
	// Aliases under /v1/client-cards for the same handlers.
	mux.Handle("GET /v1/client-cards/mine", auth(http.HandlerFunc(a.mine)))
	mux.Handle("GET /v1/client-cards/appointment/{appointmentID}", auth(http.HandlerFunc(a.byAppointment)))
	mux.Handle("GET /v1/client-cards/id/{id}", auth(http.HandlerFunc(a.getCard)))
	mux.Handle("PATCH /v1/client-cards/id/{id}", auth(http.HandlerFunc(a.patchCard)))
	mux.Handle("GET /v1/client-cards/id/{id}/visits", auth(http.HandlerFunc(a.visits)))
	mux.Handle("GET /v1/client-cards/id/{id}/notes", auth(http.HandlerFunc(a.listNotes)))
	mux.Handle("POST /v1/client-cards/id/{id}/notes", auth(http.HandlerFunc(a.addNote)))
	mux.Handle("POST /v1/client-cards/id/{id}/formulas", auth(http.HandlerFunc(a.addFormula)))
	mux.Handle("GET /v1/client-cards/id/{id}/formulas", auth(http.HandlerFunc(a.formulas)))
	mux.Handle("PUT /v1/client-cards/id/{id}/formulas/{formulaID}/repeat", auth(http.HandlerFunc(a.setFormulaRepeat)))
	mux.Handle("GET /v1/client-cards/id/{id}/consultations", auth(http.HandlerFunc(a.listCardConsultations)))
	mux.Handle("POST /v1/client-cards/id/{id}/consents", auth(http.HandlerFunc(a.consent)))
	mux.Handle("GET /v1/client-cards/id/{id}/disputes", auth(http.HandlerFunc(a.listDisputes)))
	mux.Handle("POST /v1/client-cards/id/{id}/disputes", auth(http.HandlerFunc(a.createDispute)))
}

func (a *API) fromAppointment(w http.ResponseWriter, r *http.Request) {
	if err := a.svc.CheckInternal(r.Header.Get("X-Internal-Token")); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	var req struct {
		AppointmentID  string    `json:"appointment_id"`
		OrganizationID string    `json:"organization_id"`
		MasterUserID   string    `json:"master_user_id"`
		ClientUserID   string    `json:"client_user_id"`
		ServiceName    string    `json:"service_name"`
		PriceMinor     int64     `json:"price_minor"`
		Currency       string    `json:"currency"`
		StartedAt      time.Time `json:"started_at"`
		CompletedAt    time.Time `json:"completed_at"`
		DisplayName    string    `json:"display_name"`
		Phone          *string   `json:"phone"`
		Email          *string   `json:"email"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	apptID, err1 := uuid.Parse(req.AppointmentID)
	orgID, err2 := uuid.Parse(req.OrganizationID)
	masterID, err3 := uuid.Parse(req.MasterUserID)
	clientID, err4 := uuid.Parse(req.ClientUserID)
	if err1 != nil || err2 != nil || err3 != nil || err4 != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid ids"))
		return
	}
	card, err := a.svc.FromAppointment(r.Context(), service.FromAppointmentInput{
		AppointmentID: apptID, OrganizationID: orgID, MasterUserID: masterID, ClientUserID: clientID,
		ServiceName: req.ServiceName, PriceMinor: req.PriceMinor, Currency: req.Currency,
		StartedAt: req.StartedAt, CompletedAt: req.CompletedAt, DisplayName: req.DisplayName,
		Phone: req.Phone, Email: req.Email,
	})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, cardDTO(*card))
}

func (a *API) ensureCardInternal(w http.ResponseWriter, r *http.Request) {
	if err := a.svc.CheckInternal(r.Header.Get("X-Internal-Token")); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	var req struct {
		OrganizationID string  `json:"organization_id"`
		ClientUserID   string  `json:"client_user_id"`
		MasterUserID   string  `json:"master_user_id"`
		DisplayName    string  `json:"display_name"`
		Phone          *string `json:"phone"`
		Email          *string `json:"email"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	orgID, err1 := uuid.Parse(req.OrganizationID)
	clientID, err2 := uuid.Parse(req.ClientUserID)
	masterID, err3 := uuid.Parse(req.MasterUserID)
	if err1 != nil || err2 != nil || err3 != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid ids"))
		return
	}
	card, err := a.svc.EnsureCardForMaster(r.Context(), orgID, clientID, masterID, req.DisplayName, req.Phone, req.Email)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, cardDTO(*card))
}

func (a *API) mine(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var orgID *uuid.UUID
	if v := r.URL.Query().Get("organization_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid organization_id"))
			return
		}
		orgID = &id
	}
	segment := r.URL.Query().Get("segment")
	items, err := a.svc.ListMine(r.Context(), claims.UserID, orgID, segment)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, c := range items {
		out = append(out, cardListDTO(c))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) directory(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	q := r.URL.Query()
	orgID, err := uuid.Parse(q.Get("organization_id"))
	if err != nil || orgID == uuid.Nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("organization_id is required"))
		return
	}
	var branchID *uuid.UUID
	if q.Has("branch_id") {
		id, err := uuid.Parse(q.Get("branch_id"))
		if err != nil || id == uuid.Nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid branch_id"))
			return
		}
		branchID = &id
	}
	items, err := a.svc.ListSalonDirectory(r.Context(), claims.UserID, orgID, branchID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		c := item.Card
		// Detailed notes, allergies and other personal fields stay on the card.
		out = append(out, map[string]any{
			"id": c.ID, "user_id": c.UserID, "display_name": c.DisplayName,
			"phone": c.Phone, "email": c.Email, "contacts_hidden": c.ContactsHidden,
			"photo_media_id": c.PhotoMediaID, "segment": item.Segment,
			"visit_count": item.VisitCount, "last_visit_at": item.LastVisitAt,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) byAppointment(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("appointmentID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	card, err := a.svc.ByAppointment(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	a.svc.ApplyContactPolicy(r.Context(), claims.UserID, card)
	httpx.JSON(w, http.StatusOK, cardDTO(*card))
}

func (a *API) getCard(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	card, err := a.svc.GetCard(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	a.svc.ApplyContactPolicy(r.Context(), claims.UserID, card)
	httpx.JSON(w, http.StatusOK, cardDTO(*card))
}

func (a *API) patchCard(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		DisplayName       *string         `json:"display_name"`
		Phone             *string         `json:"phone"`
		Email             *string         `json:"email"`
		Preferences       *string         `json:"preferences"`
		PhotoMediaID      *string         `json:"photo_media_id"`
		ClearPhoto        bool            `json:"clear_photo"`
		BirthDate         *string         `json:"birth_date"`
		ClearBirthDate    bool            `json:"clear_birth_date"`
		LoyaltyStatus     *string         `json:"loyalty_status"`
		SkinType          *string         `json:"skin_type"`
		SkinFeatures      *string         `json:"skin_features"`
		SkinPhotoMediaIDs json.RawMessage `json:"skin_photo_media_ids"`
		GeneralNotes      *string         `json:"general_notes"`
		Allergies         *string         `json:"allergies"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	in := domain.PatchClientCardInput{
		DisplayName: req.DisplayName, Phone: req.Phone, Email: req.Email, Preferences: req.Preferences,
		ClearPhoto: req.ClearPhoto, ClearBirthDate: req.ClearBirthDate,
		LoyaltyStatus: req.LoyaltyStatus, SkinType: req.SkinType, SkinFeatures: req.SkinFeatures,
		SkinPhotoMediaIDs: req.SkinPhotoMediaIDs, GeneralNotes: req.GeneralNotes, Allergies: req.Allergies,
	}
	if req.PhotoMediaID != nil && strings.TrimSpace(*req.PhotoMediaID) != "" {
		pid, err := uuid.Parse(strings.TrimSpace(*req.PhotoMediaID))
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid photo_media_id"))
			return
		}
		in.PhotoMediaID = &pid
	}
	if req.BirthDate != nil && strings.TrimSpace(*req.BirthDate) != "" {
		t, err := time.Parse("2006-01-02", strings.TrimSpace(*req.BirthDate))
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("birth_date must be YYYY-MM-DD"))
			return
		}
		in.BirthDate = &t
	}
	card, err := a.svc.PatchCard(r.Context(), id, claims.UserID, in)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	a.svc.ApplyContactPolicy(r.Context(), claims.UserID, card)
	httpx.JSON(w, http.StatusOK, cardDTO(*card))
}

func (a *API) listNotes(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	items, err := a.svc.ListNotes(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, n := range items {
		out = append(out, map[string]any{
			"id": n.ID.String(), "visit_id": n.VisitID.String(), "author_user_id": n.AuthorUserID.String(),
			"body": n.Body, "created_at": n.CreatedAt, "service_name": n.ServiceName, "completed_at": n.CompletedAt,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) listCardConsultations(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	items, err := a.svc.ListConsultationsForCard(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, c := range items {
		out = append(out, consultListDTO(c))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) visits(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	items, err := a.svc.ListVisits(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, v := range items {
		out = append(out, map[string]any{
			"id": v.ID.String(), "service_name": v.ServiceName, "price_minor": v.PriceMinor,
			"completed_at": v.CompletedAt, "appointment_id": v.AppointmentID.String(),
			"master_user_id": v.MasterUserID.String(),
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) addNote(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		VisitID string `json:"visit_id"`
		Body    string `json:"body"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	visitID, err := uuid.Parse(req.VisitID)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid visit_id"))
		return
	}
	if err := a.svc.AddNote(r.Context(), id, claims.UserID, visitID, req.Body); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) addFormula(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		Name        string          `json:"name"`
		Brand       string          `json:"brand"`
		Components  json.RawMessage `json:"components"`
		Oxidizer    string          `json:"oxidizer"`
		Ratio       string          `json:"ratio"`
		Comment     string          `json:"comment"`
		VisitID     *string         `json:"visit_id"`
		OmitFormula bool            `json:"omit_formula"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	var visitID *uuid.UUID
	if req.VisitID != nil && *req.VisitID != "" {
		v, err := uuid.Parse(*req.VisitID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid visit_id"))
			return
		}
		visitID = &v
	}
	f, err := a.svc.AddFormula(r.Context(), id, claims.UserID, req.Name, req.Brand, req.Components, req.Oxidizer, req.Ratio, req.Comment, visitID, req.OmitFormula)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, formulaDTO(*f))
}

func (a *API) setFormulaRepeat(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	cardID, cardErr := uuid.Parse(r.PathValue("id"))
	formulaID, formulaErr := uuid.Parse(r.PathValue("formulaID"))
	var body struct {
		Requested *bool `json:"repeat_requested"`
	}
	if cardErr != nil || formulaErr != nil || httpx.DecodeJSON(r, &body) != nil || body.Requested == nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid formula repeat request"))
		return
	}
	if err := a.svc.SetFormulaRepeat(r.Context(), cardID, claims.UserID, formulaID, *body.Requested); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{"repeat_requested": *body.Requested})
}

func (a *API) formulas(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	items, err := a.svc.ListFormulas(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, f := range items {
		out = append(out, formulaDTO(f))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) consent(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		ConsentType string `json:"consent_type"`
		Granted     bool   `json:"granted"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	if err := a.svc.SetConsent(r.Context(), id, claims.UserID, req.ConsentType, req.Granted); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func cardDTO(c domain.ClientCard) map[string]any {
	m := map[string]any{
		"id": c.ID.String(), "organization_id": c.OrganizationID.String(), "user_id": c.UserID.String(),
		"display_name": c.DisplayName, "phone": c.Phone, "email": c.Email, "preferences": c.Preferences,
		"contacts_hidden": c.ContactsHidden,
		"loyalty_status":  c.LoyaltyStatus, "skin_type": c.SkinType, "skin_features": c.SkinFeatures,
		"general_notes": c.GeneralNotes, "allergies": c.Allergies,
		"skin_photo_media_ids": jsonRaw(c.SkinPhotoMediaIDs),
	}
	if c.PhotoMediaID != nil {
		m["photo_media_id"] = c.PhotoMediaID.String()
	} else {
		m["photo_media_id"] = nil
	}
	if c.BirthDate != nil {
		m["birth_date"] = c.BirthDate.Format("2006-01-02")
	} else {
		m["birth_date"] = nil
	}
	return m
}

func cardListDTO(item domain.ClientCardListItem) map[string]any {
	dto := cardDTO(item.Card)
	dto["segment"] = item.Segment
	dto["visit_count"] = item.VisitCount
	if item.LastVisitAt != nil {
		dto["last_visit_at"] = *item.LastVisitAt
	} else {
		dto["last_visit_at"] = nil
	}
	if item.FirstVisitAt != nil {
		dto["first_visit_at"] = *item.FirstVisitAt
	} else {
		dto["first_visit_at"] = nil
	}
	return dto
}

func formulaDTO(f domain.ColorFormula) map[string]any {
	dto := map[string]any{
		"id": f.ID.String(), "created_at": f.CreatedAt, "omit_formula": f.OmitFormula, "redacted": f.Redacted,
		"repeat_requested": f.RepeatRequested,
		"created_by":       f.CreatedBy.String(),
	}
	if f.VisitID != nil {
		dto["visit_id"] = f.VisitID.String()
	}
	if f.Redacted {
		return dto
	}
	dto["name"] = f.Name
	dto["brand"] = f.Brand
	dto["components"] = json.RawMessage(f.Components)
	dto["oxidizer"] = f.Oxidizer
	dto["ratio"] = f.Ratio
	dto["comment"] = f.Comment
	return dto
}

func disputeDTO(d domain.CardDispute) map[string]any {
	return map[string]any{
		"id": d.ID.String(), "client_card_id": d.ClientCardID.String(), "reporter_user_id": d.ReporterUserID.String(),
		"field_key": d.FieldKey, "comment": d.Comment, "status": d.Status, "created_at": d.CreatedAt,
		"resolved_at": d.ResolvedAt, "resolved_by": d.ResolvedBy,
	}
}

func (a *API) internalFormula(w http.ResponseWriter, r *http.Request) {
	if err := a.svc.CheckInternal(r.Header.Get("X-Internal-Token")); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	var req struct {
		AppointmentID string          `json:"appointment_id"`
		MasterUserID  string          `json:"master_user_id"`
		Name          string          `json:"name"`
		Brand         string          `json:"brand"`
		Components    json.RawMessage `json:"components"`
		Oxidizer      string          `json:"oxidizer"`
		Ratio         string          `json:"ratio"`
		Comment       string          `json:"comment"`
		OmitFormula   bool            `json:"omit_formula"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	apptID, err := uuid.Parse(req.AppointmentID)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid appointment_id"))
		return
	}
	masterID := uuid.Nil
	if req.MasterUserID != "" {
		masterID, err = uuid.Parse(req.MasterUserID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid master_user_id"))
			return
		}
	}
	f, err := a.svc.InternalUpsertFormula(r.Context(), service.InternalFormulaInput{
		AppointmentID: apptID, MasterUserID: masterID, Name: req.Name, Brand: req.Brand,
		Components: req.Components, Oxidizer: req.Oxidizer, Ratio: req.Ratio, Comment: req.Comment, OmitFormula: req.OmitFormula,
	})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, formulaDTO(*f))
}

func (a *API) createDispute(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		FieldKey string `json:"field_key"`
		Comment  string `json:"comment"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	d, already, err := a.svc.CreateDispute(r.Context(), id, claims.UserID, req.FieldKey, req.Comment)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	status := http.StatusCreated
	if already {
		status = http.StatusOK
	}
	httpx.JSON(w, status, map[string]any{"dispute": disputeDTO(*d), "already_open": already})
}

func (a *API) listDisputes(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	items, err := a.svc.ListDisputes(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, d := range items {
		out = append(out, disputeDTO(d))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) resolveDispute(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("disputeID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		Status string `json:"status"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	d, err := a.svc.ResolveDispute(r.Context(), id, claims.UserID, req.Status)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, disputeDTO(*d))
}

func (a *API) getModelPrefs(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	p, err := a.svc.GetModelPreferences(r.Context(), claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, modelPrefDTO(*p))
}

func (a *API) patchModelPrefs(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var req struct {
		Willing    *bool     `json:"willing"`
		Notify     *bool     `json:"notify"`
		Categories *[]string `json:"categories"`
		City       *string   `json:"city"`
		DateFrom   *string   `json:"date_from"`
		DateTo     *string   `json:"date_to"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	p, err := a.svc.PatchModelPreferences(r.Context(), claims.UserID, service.PatchModelPreferencesInput{
		Willing: req.Willing, Notify: req.Notify, Categories: req.Categories, City: req.City, DateFrom: req.DateFrom, DateTo: req.DateTo,
	})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, modelPrefDTO(*p))
}

func (a *API) getModelPrefsInternal(w http.ResponseWriter, r *http.Request) {
	if err := a.svc.CheckInternal(r.Header.Get("X-Internal-Token")); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	id, err := uuid.Parse(r.PathValue("userID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid user id"))
		return
	}
	p, err := a.svc.GetModelPreferences(r.Context(), id)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, modelPrefDTO(*p))
}

func (a *API) matchModelPrefs(w http.ResponseWriter, r *http.Request) {
	if err := a.svc.CheckInternal(r.Header.Get("X-Internal-Token")); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	items, err := a.svc.MatchingModelPreferences(r.Context(), r.URL.Query().Get("category"), r.URL.Query().Get("city"), r.URL.Query().Get("date"))
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, p := range items {
		out = append(out, map[string]any{"user_id": p.UserID.String()})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func modelPrefDTO(p domain.ModelPreference) map[string]any {
	var from, to any
	if p.DateFrom != nil {
		from = p.DateFrom.Format("2006-01-02")
	}
	if p.DateTo != nil {
		to = p.DateTo.Format("2006-01-02")
	}
	return map[string]any{
		"user_id": p.UserID.String(), "willing": p.Willing, "notify": p.Notify,
		"categories": p.Categories, "city": p.City, "date_from": from, "date_to": to,
	}
}
