package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/coworking"
)

func TestCoveringWorkModeAdjacentAndOverlap(t *testing.T) {
	base := time.Date(2026, 9, 10, 0, 0, 0, 0, time.UTC)
	at := func(h, m int) time.Time { return base.Add(time.Duration(h)*time.Hour + time.Duration(m)*time.Minute) }
	chair := domain.WorkModeInterval{Mode: domain.WorkModeChair, StartsAt: at(10, 0), EndsAt: at(14, 0)}
	onsite := domain.WorkModeInterval{Mode: domain.WorkModeOnsite, StartsAt: at(15, 0), EndsAt: at(20, 0)}
	items := []domain.WorkModeInterval{chair, onsite}

	if got := coveringWorkMode(items, at(11, 0), at(12, 0)); got == nil || got.Mode != domain.WorkModeChair {
		t.Fatalf("11:00 should be chair, got %#v", got)
	}
	if got := coveringWorkMode(items, at(17, 0), at(18, 0)); got == nil || got.Mode != domain.WorkModeOnsite {
		t.Fatalf("17:00 should be onsite, got %#v", got)
	}
	if got := coveringWorkMode(items, at(14, 30), at(15, 0)); got != nil {
		t.Fatalf("14:30 gap must not match a mode, got %#v", got)
	}
	if IntervalsOverlap(at(10, 0), at(14, 0), at(14, 0), at(18, 0)) {
		t.Fatal("back-to-back 10-14 and 14-18 must not overlap")
	}
	if !IntervalsOverlap(at(10, 0), at(14, 0), at(13, 0), at(18, 0)) {
		t.Fatal("10-14 and 13-18 must overlap")
	}
}

func TestDistrictInInterval(t *testing.T) {
	central := uuid.MustParse("11111111-1111-4111-8111-111111111011")
	other := uuid.MustParse("11111111-1111-4111-8111-111111111012")
	in := domain.WorkModeInterval{Districts: []domain.GeoDistrict{{ID: central, Name: "Центральный"}}}
	if !districtInInterval(in, central) {
		t.Fatal("expected central district to match")
	}
	if districtInInterval(in, other) {
		t.Fatal("oktyabrsky must not match central-only interval")
	}
}

func TestWorkModeLabel(t *testing.T) {
	if domain.WorkModeLabel(domain.WorkModePercentage) != "На процентах" {
		t.Fatal(domain.WorkModeLabel(domain.WorkModePercentage))
	}
	if domain.WorkModeLabel(domain.WorkModeChair) != "В салоне" {
		t.Fatal(domain.WorkModeLabel(domain.WorkModeChair))
	}
	if domain.WorkModeLabel(domain.WorkModeOnsite) != "Выезд" {
		t.Fatal(domain.WorkModeLabel(domain.WorkModeOnsite))
	}
}

func TestChairOwnSalonLeaseError(t *testing.T) {
	org, branchID := uuid.New(), uuid.New()
	err := canRequestCoworkingLease(marketplaceChair(org, branchID, domain.SpaceKindCabinet),
		coworking.BranchStatus{OrganizationID: org, Active: true, SameSalon: true, OffersCoworking: true, Ready: true})
	ae, ok := apperr.As(err)
	if !ok {
		t.Fatal("expected apperr")
	}
	if ae.Code != apperr.CodeChairOwnSalonLease {
		t.Fatalf("code %s", ae.Code)
	}
	if ae.Message != "Сотрудник салона не может арендовать кресло в этом салоне." {
		t.Fatalf("message %s", ae.Message)
	}
}

func marketplaceChair(org, branch uuid.UUID, kind string) domain.SalonChair {
	return domain.SalonChair{
		ID: uuid.New(), OrganizationID: org, BranchID: branch, Status: domain.ChairStatusActive, ListedForRent: true, SpaceKind: kind,
	}
}

func mockCoworkingLookup(t *testing.T, lookup func(coworking.BranchLookup) []coworking.BranchStatus) *Service {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/internal/coworking/branches" || r.Header.Get("X-Internal-Token") != "test-token" {
			t.Errorf("unexpected Organizations request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var req coworking.BranchLookup
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("decode lookup: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if err := json.NewEncoder(w).Encode(map[string]any{"items": lookup(req)}); err != nil {
			t.Errorf("encode lookup: %v", err)
		}
	}))
	t.Cleanup(server.Close)
	return &Service{organizationsURL: server.URL, internalToken: "test-token", httpClient: server.Client()}
}

func TestMarketplaceOffersSkipUnavailableBranchesAndSameSalon(t *testing.T) {
	actor, ownOrg, externalOrg := uuid.New(), uuid.New(), uuid.New()
	ownBranch, externalBranch, closedBranch := uuid.New(), uuid.New(), uuid.New()
	disabledBranch, incompleteBranch, missingBranch := uuid.New(), uuid.New(), uuid.New()
	photo := uuid.New()
	branch := func(id, org uuid.UUID) coworking.BranchStatus {
		return coworking.BranchStatus{
			Branch: coworking.Branch{
				ID: id, Name: "Яркий филиал", City: "Москва", AddressLine: "ул. Тестовая, 1", PhotoMediaID: &photo,
			},
			OrganizationID: org, Active: true, OffersCoworking: true, Ready: true,
		}
	}
	own := branch(ownBranch, ownOrg)
	own.SameSalon = true
	closed := branch(closedBranch, externalOrg)
	closed.Active = false
	disabled := branch(disabledBranch, externalOrg)
	disabled.OffersCoworking = false
	incomplete := branch(incompleteBranch, externalOrg)
	incomplete.Ready = false

	var calls atomic.Int32
	s := mockCoworkingLookup(t, func(req coworking.BranchLookup) []coworking.BranchStatus {
		calls.Add(1)
		if req.ActorID != actor || len(req.BranchIDs) != 6 {
			t.Errorf("expected one deduplicated lookup for viewer %s, got %+v", actor, req)
		}
		return []coworking.BranchStatus{own, branch(externalBranch, externalOrg), closed, disabled, incomplete}
	})
	// Legacy listed chairs may lack a workplace photo but still require a ready,
	// opted-in branch. A ready profile alone doesn't list its draft inventory.
	legacy := marketplaceChair(externalOrg, externalBranch, domain.SpaceKindChair)
	cabinet := marketplaceChair(externalOrg, externalBranch, domain.SpaceKindCabinet)
	cabinet.PhotoMediaIDs = []uuid.UUID{uuid.New()}
	draft, inactive := legacy, cabinet
	draft.ID, draft.ListedForRent = uuid.New(), false
	inactive.ID, inactive.Status = uuid.New(), domain.ChairStatusInactive
	items := []domain.SalonChair{
		marketplaceChair(ownOrg, ownBranch, domain.SpaceKindChair),
		legacy, cabinet, draft, inactive,
		marketplaceChair(externalOrg, closedBranch, domain.SpaceKindChair),
		marketplaceChair(externalOrg, disabledBranch, domain.SpaceKindChair),
		marketplaceChair(externalOrg, incompleteBranch, domain.SpaceKindChair),
		marketplaceChair(externalOrg, missingBranch, domain.SpaceKindChair),
		marketplaceChair(ownOrg, externalBranch, domain.SpaceKindChair), // cross-salon branch mismatch
	}
	offers, err := s.marketplaceOffers(t.Context(), actor, items)
	if err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 || len(offers) != 2 || offers[0].ID != legacy.ID || offers[1].ID != cabinet.ID {
		t.Fatalf("want only external chair and cabinet after one lookup, got %d calls and %+v", calls.Load(), offers)
	}
	if got := offers[0].Branch; got.ID != externalBranch || got.AddressLine != "ул. Тестовая, 1" ||
		got.PhotoMediaID == nil || *got.PhotoMediaID != photo {
		t.Fatalf("missing metadata for legacy listing: %+v", got)
	}
}

func TestMarketplaceOffersEmptyDoesNotDependOnOrganizations(t *testing.T) {
	offers, err := (&Service{}).marketplaceOffers(t.Context(), uuid.New(), nil)
	if err != nil || offers == nil || len(offers) != 0 {
		t.Fatalf("want empty result without Organizations, got %+v, %v", offers, err)
	}
}

func TestValidateWorkplaceBranchChecksOwnershipConsentAndPhotos(t *testing.T) {
	org, branchID := uuid.New(), uuid.New()
	s := mockCoworkingLookup(t, func(req coworking.BranchLookup) []coworking.BranchStatus {
		if len(req.BranchIDs) != 1 || req.BranchIDs[0] != branchID {
			t.Errorf("expected selected branch, got %+v", req.BranchIDs)
		}
		return []coworking.BranchStatus{{
			Branch: coworking.Branch{ID: branchID}, OrganizationID: org, Active: true, Ready: true,
		}}
	})
	if err := s.validateWorkplaceBranch(t.Context(), org, branchID, false, nil); err != nil {
		t.Fatalf("drafts do not require consent or a workplace photo: %v", err)
	}
	for _, tt := range []struct {
		name     string
		org      uuid.UUID
		listed   bool
		photos   []uuid.UUID
		wantText string
	}{
		{"wrong salon even for draft", uuid.New(), false, nil, "филиал не принадлежит выбранному салону"},
		{"needs workplace photo", org, true, []uuid.UUID{uuid.Nil}, "добавьте фото рабочего места для публикации"},
		{"needs branch consent", org, true, []uuid.UUID{uuid.New()}, "включите коворкинг и заполните профиль филиала (фото, состав помещения, количество мест)"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			err := s.validateWorkplaceBranch(t.Context(), tt.org, branchID, tt.listed, tt.photos)
			if ae, ok := apperr.As(err); !ok || ae.Code != apperr.CodeValidation || ae.Message != tt.wantText {
				t.Fatalf("expected %q, got %v", tt.wantText, err)
			}
		})
	}
}

func TestCoworkingLeaseRequiresCurrentBranchEligibility(t *testing.T) {
	org, branchID := uuid.New(), uuid.New()
	c := marketplaceChair(org, branchID, domain.SpaceKindChair)
	branch := coworking.BranchStatus{
		Branch: coworking.Branch{ID: branchID}, OrganizationID: org, Active: true, OffersCoworking: true, Ready: true,
	}
	if err := canRequestCoworkingLease(c, branch); err != nil {
		t.Fatalf("outside master can request a ready legacy listing: %v", err)
	}
	for _, modify := range []func(*coworking.BranchStatus){
		func(b *coworking.BranchStatus) { b.Active = false },
		func(b *coworking.BranchStatus) { b.OffersCoworking = false },
		func(b *coworking.BranchStatus) { b.Ready = false },
		func(b *coworking.BranchStatus) { b.OrganizationID = uuid.New() },
	} {
		invalid := branch
		modify(&invalid)
		err := canRequestCoworkingLease(c, invalid)
		if ae, ok := apperr.As(err); !ok || ae.Code != apperr.CodeNotFound {
			t.Errorf("expected unavailable branch to reject direct lease request, got %v", err)
		}
	}
}

func TestCoworkingLookupFailsClosedWithoutOrganizations(t *testing.T) {
	branchID := uuid.New()
	got, err := (&Service{}).lookupCoworkingBranches(context.Background(), uuid.New(), []uuid.UUID{branchID})
	if ae, ok := apperr.As(err); got != nil || !ok || ae.Code != apperr.CodeInternal {
		t.Fatalf("want retryable failure, not unchecked access, got %+v, %v", got, err)
	}
}
