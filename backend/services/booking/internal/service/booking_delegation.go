package service

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
)

func (s *Service) requireDelegatedBooking(ctx context.Context, actor, master, orgID, branchID uuid.UUID) error {
	if orgID == uuid.Nil || branchID == uuid.Nil {
		return apperr.Forbidden("salon booking delegation requires a branch")
	}
	// Organizations stores owner/admin memberships at the organization level,
	// so they manage only branches that Organizations assigns to that salon.
	if err := s.requireMembership(ctx, orgID, actor, "owner", "admin"); err != nil {
		return err
	}
	// A salon owner or admin can also be the assigned master.
	if err := s.requireMembership(ctx, orgID, master, "master", "owner", "admin"); err != nil {
		return err
	}
	var org struct {
		ID     uuid.UUID `json:"id"`
		Type   string    `json:"type"`
		Status string    `json:"status"`
	}
	if err := s.readDelegationScope(ctx, "/v1/internal/organizations/"+orgID.String(), &org); err != nil {
		return err
	}
	if org.ID != orgID || org.Status != "active" || (org.Type != "salon" && org.Type != "network") {
		return apperr.Forbidden("booking delegation is only available to active salons")
	}
	return s.requireDelegatedBranch(ctx, orgID, branchID)
}

func (s *Service) requireDelegatedBranch(ctx context.Context, orgID, branchID uuid.UUID) error {
	if branchID == uuid.Nil {
		return apperr.Forbidden("salon booking delegation requires a branch")
	}
	var branch struct {
		ID             uuid.UUID `json:"id"`
		OrganizationID uuid.UUID `json:"organization_id"`
		Active         bool      `json:"active"`
	}
	if err := s.readDelegationScope(ctx, "/v1/branches/"+branchID.String(), &branch); err != nil {
		return err
	}
	if branch.ID != branchID || branch.OrganizationID != orgID || !branch.Active {
		return apperr.Forbidden("branch is not managed by the salon")
	}
	return nil
}

func (s *Service) readDelegationScope(ctx context.Context, path string, out any) error {
	if s.organizationsURL == "" || s.internalToken == "" {
		return apperr.Internal(fmt.Errorf("organizations delegation check is not configured"))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.organizationsURL+path, nil)
	if err != nil {
		return apperr.Internal(err)
	}
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return apperr.Internal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return apperr.Forbidden("salon or branch is not managed")
	}
	if resp.StatusCode != http.StatusOK {
		return apperr.Internal(fmt.Errorf("organizations delegation check status %d", resp.StatusCode))
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(out); err != nil {
		return apperr.Internal(err)
	}
	return nil
}

func (s *Service) requireDelegatedAppointment(ctx context.Context, actor uuid.UUID, a *domain.Appointment) error {
	if err := s.requireDelegatedBooking(ctx, actor, a.MasterUserID, a.OrganizationID, a.BranchID); err != nil {
		return err
	}
	return s.requireDelegatedWorkLocation(ctx, a)
}

// Work modes can put a visit outside the branch from the profile or occurrence.
// Direct participants keep their existing booking rights for those visits.
func (s *Service) requireDelegatedWorkLocation(ctx context.Context, a *domain.Appointment) error {
	switch a.WorkMode {
	case "":
		return nil
	case domain.WorkModeChair:
		if a.ChairID != nil {
			chair, err := s.store.GetChair(ctx, *a.ChairID)
			if err != nil {
				return apperr.Internal(err)
			}
			if chair != nil && chair.OrganizationID == a.OrganizationID && chair.BranchID == a.BranchID {
				return nil
			}
		}
	case domain.WorkModePercentage:
		if a.WorkModeIntervalID != nil {
			mode, err := s.store.GetWorkModeInterval(ctx, *a.WorkModeIntervalID)
			if err != nil {
				return apperr.Internal(err)
			}
			if mode != nil && mode.MasterUserID == a.MasterUserID && mode.Mode == a.WorkMode &&
				mode.OrganizationID != nil && *mode.OrganizationID == a.OrganizationID &&
				(mode.BranchID == nil || *mode.BranchID == a.BranchID) {
				return nil
			}
		}
	}
	return apperr.Forbidden("the appointment work location is outside the salon branch")
}
