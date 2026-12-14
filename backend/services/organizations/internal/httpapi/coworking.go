package httpapi

import (
	"net/http"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/coworking"
	"github.com/zlobin/zlobin-beauty/backend/shared/httpx"
)

// branchCoworking gives the owner the same readiness decision that Booking uses.
func (a *API) branchCoworking(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	branchID, err := uuid.Parse(r.PathValue("branchID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid branch id"))
		return
	}
	items, err := a.svc.CoworkingBranches(r.Context(), coworking.BranchLookup{BranchIDs: []uuid.UUID{branchID}})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	if len(items) == 0 {
		httpx.WriteError(w, r, a.log, apperr.NotFound("branch not found"))
		return
	}
	b := items[0]
	allowed, err := a.svc.HasActiveMembership(r.Context(), b.OrganizationID, claims.UserID, "owner", "admin")
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	if !allowed {
		httpx.WriteError(w, r, a.log, apperr.Forbidden("not allowed to manage branch coworking"))
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.JSON(w, http.StatusOK, b)
}

func (a *API) internalCoworkingBranches(w http.ResponseWriter, r *http.Request) {
	if a.internalToken == "" || r.Header.Get("X-Internal-Token") != a.internalToken {
		httpx.WriteError(w, r, a.log, apperr.Unauthorized("invalid internal token"))
		return
	}
	var req coworking.BranchLookup
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	items, err := a.svc.CoworkingBranches(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

// Keep the single-branch response compatible with older Booking instances.
func (a *API) internalBranchCoworking(w http.ResponseWriter, r *http.Request) {
	if a.internalToken == "" || r.Header.Get("X-Internal-Token") != a.internalToken {
		httpx.WriteError(w, r, a.log, apperr.Unauthorized("invalid internal token"))
		return
	}
	branchID, err := uuid.Parse(r.PathValue("branchID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid branch id"))
		return
	}
	items, err := a.svc.CoworkingBranches(r.Context(), coworking.BranchLookup{BranchIDs: []uuid.UUID{branchID}})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	if len(items) == 0 {
		httpx.WriteError(w, r, a.log, apperr.NotFound("branch not found"))
		return
	}
	b := items[0]
	httpx.JSON(w, http.StatusOK, map[string]any{
		"offers_coworking": b.OffersCoworking,
		"ready":            b.Active && b.OffersCoworking && b.Ready,
		"chair_count":      b.ChairCount,
		"cabinet_count":    b.CabinetCount,
		"facilities":       b.Branch.Facilities,
		"facilities_other": b.Branch.FacilitiesOther,
		"consumables":      b.Branch.Consumables,
	})
}
