package service

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/ids"
	"github.com/zlobin/zlobin-beauty/backend/shared/moderation"
	"github.com/zlobin/zlobin-beauty/backend/shared/tz"
)

type Service struct {
	store            *store.Store
	identityURL      string
	bookingURL       string
	marketplaceURL   string
	commerceURL      string
	internalToken    string
	httpClient       *http.Client
	now              func() time.Time
}

func New(st *store.Store) *Service {
	return &Service{
		store:      st,
		now:        time.Now,
		httpClient: &http.Client{Timeout: 20 * time.Second},
	}
}

type CreateOrgInput struct {
	Name        string
	Type        string
	City        string
	AddressLine string
	// Optional first branch. Create branch when BranchName is non-empty
	// (legacy clients always send branch_name + city + address).
	BranchName        string
	BranchCity        string
	BranchAddressLine string
	Timezone          string
	CreatedBy         uuid.UUID
}

type OrgBundle struct {
	Organization domain.Organization
	Branch       *domain.Branch
}

type UpdateOrgInput struct {
	ActorID      uuid.UUID
	OrgID        uuid.UUID
	Name         *string
	Description  *string
	Published    *bool
	DeliveryNote *string
	LogoMediaID  *uuid.UUID
	ClearLogo    bool
}

type UpdateBranchInput struct {
	ActorID           uuid.UUID
	BranchID          uuid.UUID
	Name              *string
	City              *string
	AddressLine       *string
	Phone             *string
	Timezone          *string
	Published         *bool
	PickupEnabled     *bool
	Latitude          *float64
	Longitude         *float64
	WorkingHoursNote  *string
	PhotoMediaID      *uuid.UUID
	ClearPhotoMedia   bool
	OffersCoworking   *bool
	ChairCount        *int
	CabinetCount      *int
	Facilities        map[string]bool
	FacilitiesOther   *string
	Consumables       *domain.BranchConsumables
	SetFacilities     bool
	SetConsumables    bool
}

func (s *Service) Create(ctx context.Context, in CreateOrgInput) (*OrgBundle, error) {
	name := strings.TrimSpace(in.Name)
	city := strings.TrimSpace(in.City)
	address := strings.TrimSpace(in.AddressLine)
	branchName := strings.TrimSpace(in.BranchName)
	branchCity := strings.TrimSpace(in.BranchCity)
	branchAddress := strings.TrimSpace(in.BranchAddressLine)
	orgType := strings.TrimSpace(in.Type)

	if name == "" || city == "" {
		return nil, apperr.Validation("name and city are required")
	}
	// Legacy clients send branch_name + shared city/address_line without separate branch fields.
	if branchName != "" {
		if branchCity == "" {
			branchCity = city
		}
		if branchAddress == "" {
			branchAddress = address
		}
		if branchCity == "" || branchAddress == "" {
			return nil, apperr.Validation("branch city and address_line are required when branch_name is set")
		}
	}

	modFields := map[string]string{"name": name, "city": city, "address_line": address}
	if branchName != "" {
		modFields["branch_name"] = branchName
		modFields["branch_city"] = branchCity
		modFields["branch_address_line"] = branchAddress
	}
	if err := moderation.ValidateFields(modFields); err != nil {
		return nil, err
	}
	if orgType == "" {
		orgType = "salon"
	}
	if orgType != "salon" && orgType != "supplier" && orgType != "network" {
		return nil, apperr.Validation("invalid organization type")
	}
	cityForTZ := branchCity
	if cityForTZ == "" {
		cityForTZ = city
	}
	var branchTZ string
	if branchName != "" {
		resolved, err := tz.ResolveForBranch(in.Timezone, cityForTZ)
		if err != nil {
			if errors.Is(err, tz.ErrTimezoneRequired) {
				return nil, apperr.Validation("timezone is required when city has no known IANA mapping")
			}
			return nil, apperr.Validation(err.Error())
		}
		branchTZ = resolved
	}
	now := s.now().UTC()
	org := domain.Organization{
		ID: ids.New(), Name: name, Type: orgType, Status: "active",
		City: city, AddressLine: address,
		CreatedBy: in.CreatedBy, CreatedAt: now, UpdatedAt: now,
	}
	var branch *domain.Branch
	if branchName != "" {
		branch = &domain.Branch{
			ID: ids.New(), OrganizationID: org.ID, Name: branchName, City: branchCity, AddressLine: branchAddress,
			Timezone: branchTZ, CancelWindowHours: 12, AutoConfirm: false, PickupEnabled: true, CreatedAt: now, UpdatedAt: now,
		}
	}
	membership := domain.Membership{
		ID: ids.New(), OrganizationID: org.ID, UserID: in.CreatedBy, Role: "owner", Status: "active", CreatedAt: now,
	}
	if err := s.store.CreateOrgWithOwner(ctx, org, branch, membership); err != nil {
		return nil, apperr.Internal(err)
	}
	// Ownership is organization membership only — do not grant identity salon_owner/master.
	return &OrgBundle{Organization: org, Branch: branch}, nil
}

type AddBranchInput struct {
	Name        string
	City        string
	AddressLine string
	Phone       string
	Timezone    string
	Latitude    *float64
	Longitude   *float64
}

func (s *Service) AddBranch(ctx context.Context, actor, orgID uuid.UUID, in AddBranchInput) (*domain.Branch, error) {
	if err := s.requireOwnerAdmin(ctx, orgID, actor); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(in.Name)
	city := strings.TrimSpace(in.City)
	addr := strings.TrimSpace(in.AddressLine)
	if name == "" || city == "" || addr == "" {
		return nil, apperr.Validation("name, city and address_line are required")
	}
	if err := moderation.ValidateFields(map[string]string{
		"name": name, "city": city, "address_line": addr, "phone": strings.TrimSpace(in.Phone),
	}); err != nil {
		return nil, err
	}
	branchTZ, err := tz.ResolveForBranch(in.Timezone, city)
	if err != nil {
		if errors.Is(err, tz.ErrTimezoneRequired) {
			return nil, apperr.Validation("timezone is required when city has no known IANA mapping")
		}
		return nil, apperr.Validation(err.Error())
	}
	now := s.now().UTC()
	b := domain.Branch{
		ID: ids.New(), OrganizationID: orgID, Name: name, City: city, AddressLine: addr,
		Phone: strings.TrimSpace(in.Phone), Timezone: branchTZ, CancelWindowHours: 12,
		PickupEnabled: true, Published: false, Latitude: in.Latitude, Longitude: in.Longitude,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := s.store.CreateBranch(ctx, b); err != nil {
		return nil, apperr.Internal(err)
	}
	return &b, nil
}

// ListOwnedOrganizations returns orgs where the user has an active owner membership.
func (s *Service) ListOwnedOrganizations(ctx context.Context, userID uuid.UUID) ([]domain.Organization, error) {
	memberships, err := s.store.ListMembershipsByUser(ctx, userID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	out := make([]domain.Organization, 0)
	seen := map[uuid.UUID]struct{}{}
	for _, m := range memberships {
		if m.Role != "owner" {
			continue
		}
		if _, ok := seen[m.OrganizationID]; ok {
			continue
		}
		seen[m.OrganizationID] = struct{}{}
		org, err := s.store.GetOrg(ctx, m.OrganizationID)
		if err != nil {
			return nil, apperr.Internal(err)
		}
		if org == nil {
			continue
		}
		out = append(out, *org)
	}
	return out, nil
}

// DeactivateMembershipsForUser removes all active memberships for account deletion cleanup.
func (s *Service) DeactivateMembershipsForUser(ctx context.Context, userID uuid.UUID) (int64, error) {
	n, err := s.store.DeactivateMembershipsForUser(ctx, userID)
	if err != nil {
		return 0, apperr.Internal(err)
	}
	return n, nil
}

func (s *Service) MyOrgs(ctx context.Context, userID uuid.UUID) ([]domain.Organization, map[uuid.UUID][]domain.Branch, map[uuid.UUID][]domain.Membership, error) {
	memberships, err := s.store.ListMembershipsByUser(ctx, userID)
	if err != nil {
		return nil, nil, nil, apperr.Internal(err)
	}
	orgs := make([]domain.Organization, 0)
	branches := map[uuid.UUID][]domain.Branch{}
	byOrgMem := map[uuid.UUID][]domain.Membership{}
	seen := map[uuid.UUID]struct{}{}
	for _, m := range memberships {
		byOrgMem[m.OrganizationID] = append(byOrgMem[m.OrganizationID], m)
		if _, ok := seen[m.OrganizationID]; ok {
			continue
		}
		seen[m.OrganizationID] = struct{}{}
		org, err := s.store.GetOrg(ctx, m.OrganizationID)
		if err != nil {
			return nil, nil, nil, apperr.Internal(err)
		}
		if org == nil {
			continue
		}
		orgs = append(orgs, *org)
		bs, err := s.store.ListBranches(ctx, org.ID)
		if err != nil {
			return nil, nil, nil, apperr.Internal(err)
		}
		branches[org.ID] = bs
	}
	return orgs, branches, byOrgMem, nil
}

func (s *Service) AddMasterMembership(ctx context.Context, orgID, actorID, masterUserID uuid.UUID) error {
	ok, err := s.store.HasMembership(ctx, orgID, actorID, "owner", "admin")
	if err != nil {
		return apperr.Internal(err)
	}
	if !ok {
		return apperr.Forbidden("not allowed to manage memberships")
	}
	now := s.now().UTC()
	return apperrOrNil(s.store.UpsertMembership(ctx, domain.Membership{
		ID: ids.New(), OrganizationID: orgID, UserID: masterUserID, Role: "master", Status: "active", CreatedAt: now,
	}))
}

func (s *Service) CountDistinctActiveOwners(ctx context.Context) (int, error) {
	n, err := s.store.CountDistinctActiveOwners(ctx)
	if err != nil {
		return 0, apperr.Internal(err)
	}
	return n, nil
}

func (s *Service) GetOrg(ctx context.Context, id uuid.UUID) (*domain.Organization, error) {
	o, err := s.store.GetOrg(ctx, id)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if o == nil {
		return nil, apperr.NotFound("organization not found")
	}
	return o, nil
}

func (s *Service) GetBranch(ctx context.Context, id uuid.UUID) (*domain.Branch, error) {
	b, err := s.store.GetBranch(ctx, id)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if b == nil {
		return nil, apperr.NotFound("branch not found")
	}
	return b, nil
}

func (s *Service) HasActiveMembership(ctx context.Context, orgID, userID uuid.UUID, roles ...string) (bool, error) {
	ok, err := s.store.HasMembership(ctx, orgID, userID, roles...)
	if err != nil {
		return false, apperr.Internal(err)
	}
	return ok, nil
}

// SupplierOrgForUser resolves the supplier organization for a contact user (owner or active rep).
func (s *Service) SupplierOrgForUser(ctx context.Context, userID uuid.UUID) (uuid.UUID, error) {
	memberships, err := s.store.ListMembershipsByUser(ctx, userID)
	if err != nil {
		return uuid.Nil, apperr.Internal(err)
	}
	for _, m := range memberships {
		if m.Role != "owner" && m.Role != "admin" {
			continue
		}
		org, err := s.store.GetOrg(ctx, m.OrganizationID)
		if err != nil {
			return uuid.Nil, apperr.Internal(err)
		}
		if org != nil && org.Type == "supplier" {
			return org.ID, nil
		}
	}
	rep, err := s.store.GetRepresentativeByUserAny(ctx, userID)
	if err != nil {
		return uuid.Nil, apperr.Internal(err)
	}
	if rep != nil && rep.Active {
		org, err := s.store.GetOrg(ctx, rep.OrganizationID)
		if err != nil {
			return uuid.Nil, apperr.Internal(err)
		}
		if org != nil && org.Type == "supplier" {
			return org.ID, nil
		}
	}
	return uuid.Nil, apperr.NotFound("supplier organization not found")
}

func (s *Service) requireOwner(ctx context.Context, orgID, actorID uuid.UUID) error {
	ok, err := s.store.HasMembership(ctx, orgID, actorID, "owner")
	if err != nil {
		return apperr.Internal(err)
	}
	if !ok {
		return apperr.Forbidden("not allowed")
	}
	return nil
}

func (s *Service) requireOwnerAdmin(ctx context.Context, orgID, actorID uuid.UUID) error {
	ok, err := s.store.HasMembership(ctx, orgID, actorID, "owner", "admin")
	if err != nil {
		return apperr.Internal(err)
	}
	if !ok {
		return apperr.Forbidden("not allowed")
	}
	return nil
}

func (s *Service) OrgReadiness(ctx context.Context, orgID, actorID uuid.UUID) (*domain.Readiness, error) {
	if err := s.requireOwnerAdmin(ctx, orgID, actorID); err != nil {
		return nil, err
	}
	org, err := s.store.GetOrg(ctx, orgID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if org == nil {
		return nil, apperr.NotFound("organization not found")
	}
	branches, err := s.store.ListBranches(ctx, orgID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return evaluateOrgReadiness(*org, branches), nil
}

func (s *Service) BranchReadiness(ctx context.Context, branchID, actorID uuid.UUID) (*domain.Readiness, error) {
	b, err := s.store.GetBranch(ctx, branchID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if b == nil {
		return nil, apperr.NotFound("branch not found")
	}
	if err := s.requireOwnerAdmin(ctx, b.OrganizationID, actorID); err != nil {
		return nil, err
	}
	return evaluateBranchReadiness(*b), nil
}

func (s *Service) UpdateOrg(ctx context.Context, in UpdateOrgInput) (*domain.Organization, error) {
	if err := s.requireOwnerAdmin(ctx, in.OrgID, in.ActorID); err != nil {
		return nil, err
	}
	org, err := s.store.GetOrg(ctx, in.OrgID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if org == nil {
		return nil, apperr.NotFound("organization not found")
	}
	if in.Name != nil {
		name := strings.TrimSpace(*in.Name)
		if name == "" {
			return nil, apperr.Validation("name cannot be empty")
		}
		if err := moderation.ValidateFields(map[string]string{"name": name}); err != nil {
			return nil, err
		}
		org.Name = name
	}
	if in.Description != nil {
		org.Description = strings.TrimSpace(*in.Description)
		if err := moderation.ValidateFields(map[string]string{"description": org.Description}); err != nil {
			return nil, err
		}
	}
	if in.DeliveryNote != nil {
		org.DeliveryNote = strings.TrimSpace(*in.DeliveryNote)
	}
	if in.ClearLogo {
		org.LogoMediaID = nil
	} else if in.LogoMediaID != nil {
		org.LogoMediaID = in.LogoMediaID
	}
	if in.Published != nil {
		if *in.Published {
			branches, err := s.store.ListBranches(ctx, org.ID)
			if err != nil {
				return nil, apperr.Internal(err)
			}
			ready := evaluateOrgReadiness(*org, branches)
			if !ready.Ready {
				return nil, apperr.Validation("organization is not ready for publication: " + strings.Join(ready.Missing, ", "))
			}
		}
		org.Published = *in.Published
	}
	org.UpdatedAt = s.now().UTC()
	if err := s.store.UpdateOrg(ctx, *org); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apperr.NotFound("organization not found")
		}
		return nil, apperr.Internal(err)
	}
	return org, nil
}

func (s *Service) ListSuppliers(ctx context.Context) ([]domain.SupplierListItem, error) {
	items, err := s.store.ListPublishedSuppliers(ctx)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if items == nil {
		items = []domain.SupplierListItem{}
	}
	return items, nil
}

func (s *Service) GetSupplier(ctx context.Context, id uuid.UUID) (*domain.SupplierListItem, error) {
	item, err := s.store.GetPublishedSupplier(ctx, id)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if item == nil {
		return nil, apperr.NotFound("supplier not found")
	}
	return item, nil
}

func (s *Service) UpdateBranch(ctx context.Context, in UpdateBranchInput) (*domain.Branch, error) {
	b, err := s.store.GetBranch(ctx, in.BranchID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if b == nil {
		return nil, apperr.NotFound("branch not found")
	}
	if err := s.requireOwnerAdmin(ctx, b.OrganizationID, in.ActorID); err != nil {
		return nil, err
	}
	if in.Name != nil {
		name := strings.TrimSpace(*in.Name)
		if name == "" {
			return nil, apperr.Validation("name cannot be empty")
		}
		if err := moderation.ValidateFields(map[string]string{"name": name}); err != nil {
			return nil, err
		}
		b.Name = name
	}
	if in.City != nil {
		city := strings.TrimSpace(*in.City)
		if city == "" {
			return nil, apperr.Validation("city cannot be empty")
		}
		b.City = city
	}
	if in.AddressLine != nil {
		addr := strings.TrimSpace(*in.AddressLine)
		if addr == "" {
			return nil, apperr.Validation("address_line cannot be empty")
		}
		b.AddressLine = addr
	}
	if in.Phone != nil {
		b.Phone = strings.TrimSpace(*in.Phone)
	}
	if in.Timezone != nil {
		next := strings.TrimSpace(*in.Timezone)
		if next == "" {
			return nil, apperr.Validation("timezone cannot be empty")
		}
		if !tz.Valid(next) {
			return nil, apperr.Validation("invalid timezone")
		}
		b.Timezone = next
	}
	if in.Published != nil {
		if *in.Published {
			if !b.Active {
				return nil, apperr.Conflict("closed branch cannot be published")
			}
			ready := evaluateBranchReadiness(*b)
			if !ready.Ready {
				return nil, apperr.Validation("branch is not ready for publication: " + strings.Join(ready.Missing, ", "))
			}
		}
		b.Published = *in.Published
	}
	if in.PickupEnabled != nil {
		b.PickupEnabled = *in.PickupEnabled
	}
	if in.Latitude != nil {
		b.Latitude = in.Latitude
	}
	if in.Longitude != nil {
		b.Longitude = in.Longitude
	}
	if in.WorkingHoursNote != nil {
		b.WorkingHoursNote = strings.TrimSpace(*in.WorkingHoursNote)
	}
	if in.ClearPhotoMedia {
		b.PhotoMediaID = nil
	} else if in.PhotoMediaID != nil {
		b.PhotoMediaID = in.PhotoMediaID
	}
	if in.OffersCoworking != nil {
		b.OffersCoworking = *in.OffersCoworking
	}
	if in.ChairCount != nil {
		if *in.ChairCount < 0 {
			return nil, apperr.Validation("chair_count must be >= 0")
		}
		b.ChairCount = *in.ChairCount
	}
	if in.CabinetCount != nil {
		if *in.CabinetCount < 0 {
			return nil, apperr.Validation("cabinet_count must be >= 0")
		}
		b.CabinetCount = *in.CabinetCount
	}
	if in.SetFacilities {
		b.Facilities = in.Facilities
		if b.Facilities == nil {
			b.Facilities = map[string]bool{}
		}
	}
	if in.FacilitiesOther != nil {
		b.FacilitiesOther = strings.TrimSpace(*in.FacilitiesOther)
	}
	if in.SetConsumables && in.Consumables != nil {
		c := *in.Consumables
		if c.Custom == nil {
			c.Custom = []string{}
		}
		cleaned := make([]string, 0, len(c.Custom))
		for _, item := range c.Custom {
			item = strings.TrimSpace(item)
			if item != "" {
				cleaned = append(cleaned, item)
			}
		}
		c.Custom = cleaned
		b.Consumables = c
	}
	if b.OffersCoworking {
		if b.ChairCount < 1 && b.CabinetCount < 1 {
			return nil, apperr.Validation("укажите количество кресел или кабинетов для коворкинга")
		}
		hasFacility := false
		for _, on := range b.Facilities {
			if on {
				hasFacility = true
				break
			}
		}
		if !hasFacility && strings.TrimSpace(b.FacilitiesOther) == "" {
			return nil, apperr.Validation("укажите состав помещения (санузел, подсобка и т.д.)")
		}
		photos, err := s.store.CountBranchPhotos(ctx, b.ID)
		if err != nil {
			return nil, apperr.Internal(err)
		}
		if photos < 1 && b.PhotoMediaID == nil {
			return nil, apperr.Validation("добавьте хотя бы одно фото филиала для коворкинга")
		}
	}
	b.UpdatedAt = s.now().UTC()
	if err := s.store.UpdateBranch(ctx, *b); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apperr.NotFound("branch not found")
		}
		return nil, apperr.Internal(err)
	}
	return b, nil
}

// BranchCoworkingReady reports whether the branch may list coworking spaces.
func (s *Service) BranchCoworkingReady(ctx context.Context, branchID uuid.UUID) (bool, error) {
	b, err := s.store.GetBranch(ctx, branchID)
	if err != nil {
		return false, apperr.Internal(err)
	}
	if b == nil {
		return false, apperr.NotFound("branch not found")
	}
	if !b.OffersCoworking {
		return false, nil
	}
	if b.ChairCount < 1 && b.CabinetCount < 1 {
		return false, nil
	}
	hasFacility := false
	for _, on := range b.Facilities {
		if on {
			hasFacility = true
			break
		}
	}
	if !hasFacility && strings.TrimSpace(b.FacilitiesOther) == "" {
		return false, nil
	}
	photos, err := s.store.CountBranchPhotos(ctx, b.ID)
	if err != nil {
		return false, apperr.Internal(err)
	}
	return photos > 0 || b.PhotoMediaID != nil, nil
}

func (s *Service) ListPickupBranches(ctx context.Context, city string) ([]domain.Branch, error) {
	items, err := s.store.ListPickupBranches(ctx, strings.TrimSpace(city))
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if items == nil {
		items = []domain.Branch{}
	}
	return items, nil
}

func evaluateBranchReadiness(b domain.Branch) *domain.Readiness {
	checks := []domain.ReadinessCheck{
		{Key: "branch_name", Label: "Название филиала", OK: nonEmpty(b.Name)},
		{Key: "branch_city", Label: "Город", OK: nonEmpty(b.City)},
		{Key: "branch_address", Label: "Адрес", OK: nonEmpty(b.AddressLine)},
		{Key: "branch_phone", Label: "Телефон", OK: nonEmpty(b.Phone)},
		{Key: "branch_timezone", Label: "Часовой пояс", OK: nonEmpty(b.Timezone) && tz.Valid(b.Timezone)},
	}
	return finalizeReadiness(checks)
}

func evaluateOrgReadiness(org domain.Organization, branches []domain.Branch) *domain.Readiness {
	active := 0
	for _, b := range branches {
		if b.Active {
			active++
		}
	}
	checks := []domain.ReadinessCheck{
		{Key: "org_name", Label: "Название салона", OK: nonEmpty(org.Name)},
		{Key: "org_branch", Label: "Хотя бы один активный филиал", OK: active > 0},
	}
	branchReady := false
	for _, b := range branches {
		if !b.Active {
			continue
		}
		br := evaluateBranchReadiness(b)
		if br.Ready {
			branchReady = true
			break
		}
	}
	checks = append(checks, domain.ReadinessCheck{
		Key: "branch_ready", Label: "Филиал с полным адресом и телефоном", OK: branchReady,
	})
	// Working hours live in booking (master schedule); branch publication checks address fields only.
	return finalizeReadiness(checks)
}

func finalizeReadiness(checks []domain.ReadinessCheck) *domain.Readiness {
	var missing []string
	for i := range checks {
		if !checks[i].OK {
			missing = append(missing, checks[i].Key)
			checks[i].Missing = checks[i].Label
		}
	}
	if missing == nil {
		missing = []string{}
	}
	return &domain.Readiness{Ready: len(missing) == 0, Missing: missing, Checks: checks}
}

func nonEmpty(s string) bool { return strings.TrimSpace(s) != "" }

func apperrOrNil(err error) error {
	if err != nil {
		return apperr.Internal(err)
	}
	return nil
}

func (s *Service) ListBranchPhotos(ctx context.Context, branchID uuid.UUID) ([]domain.BranchPhoto, error) {
	b, err := s.store.GetBranch(ctx, branchID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if b == nil {
		return nil, apperr.NotFound("branch not found")
	}
	items, err := s.store.ListBranchPhotos(ctx, branchID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if items == nil {
		items = []domain.BranchPhoto{}
	}
	return items, nil
}

func (s *Service) AddBranchPhoto(ctx context.Context, actorID, branchID, mediaID uuid.UUID, sortOrder int) (*domain.BranchPhoto, error) {
	b, err := s.store.GetBranch(ctx, branchID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if b == nil {
		return nil, apperr.NotFound("branch not found")
	}
	if err := s.requireOwnerAdmin(ctx, b.OrganizationID, actorID); err != nil {
		return nil, err
	}
	if mediaID == uuid.Nil {
		return nil, apperr.Validation("media_id is required")
	}
	now := s.now().UTC()
	p := domain.BranchPhoto{
		ID: ids.New(), BranchID: branchID, MediaID: mediaID, SortOrder: sortOrder, CreatedAt: now,
	}
	if err := s.store.CreateBranchPhoto(ctx, p); err != nil {
		return nil, apperr.Internal(err)
	}
	return &p, nil
}

func (s *Service) DeleteBranchPhoto(ctx context.Context, actorID, photoID uuid.UUID) error {
	p, err := s.store.GetBranchPhoto(ctx, photoID)
	if err != nil {
		return apperr.Internal(err)
	}
	if p == nil {
		return apperr.NotFound("branch photo not found")
	}
	b, err := s.store.GetBranch(ctx, p.BranchID)
	if err != nil {
		return apperr.Internal(err)
	}
	if b == nil {
		return apperr.NotFound("branch not found")
	}
	if err := s.requireOwnerAdmin(ctx, b.OrganizationID, actorID); err != nil {
		return err
	}
	if err := s.store.DeleteBranchPhoto(ctx, photoID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound("branch photo not found")
		}
		return apperr.Internal(err)
	}
	return nil
}
