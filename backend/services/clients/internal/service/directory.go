package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
)

// ListSalonDirectory gives active owner/admin members the same organization
// scope they already have when opening a card. ListMine retains its personal ACL.
func (s *Service) ListSalonDirectory(ctx context.Context, actor, orgID uuid.UUID, branchID *uuid.UUID) ([]domain.ClientCardListItem, error) {
	if orgID == uuid.Nil || (branchID != nil && *branchID == uuid.Nil) {
		return nil, apperr.Validation("invalid directory scope")
	}
	if !s.membershipHas(ctx, orgID, actor, "owner", "admin") {
		return nil, apperr.Forbidden("active salon owner or admin membership is required")
	}
	if err := s.validateDirectoryScope(ctx, orgID, branchID); err != nil {
		return nil, err
	}

	var clientIDs, appointmentIDs []uuid.UUID
	if branchID != nil {
		var err error
		clientIDs, appointmentIDs, err = s.branchDirectoryAssociations(ctx, orgID, *branchID)
		if err != nil {
			return nil, err
		}
		if len(clientIDs) == 0 {
			return []domain.ClientCardListItem{}, nil
		}
	}
	cards, err := s.store.ListCardsForOrganization(ctx, orgID, clientIDs)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return s.summarizeCards(ctx, cards, appointmentIDs, "")
}

func (s *Service) validateDirectoryScope(ctx context.Context, orgID uuid.UUID, branchID *uuid.UUID) error {
	var org struct {
		ID     uuid.UUID `json:"id"`
		Type   string    `json:"type"`
		Status string    `json:"status"`
	}
	found, err := s.readDirectoryJSON(ctx, s.organizationsURL+"/v1/internal/organizations/"+orgID.String(), true, &org)
	if err != nil {
		return err
	}
	if !found || org.ID != orgID || org.Status != "active" || (org.Type != "salon" && org.Type != "network") {
		return apperr.Forbidden("active salon organization is required")
	}
	if branchID == nil {
		return nil
	}
	var branch struct {
		ID             uuid.UUID `json:"id"`
		OrganizationID uuid.UUID `json:"organization_id"`
		Active         bool      `json:"active"`
	}
	found, err = s.readDirectoryJSON(ctx, s.organizationsURL+"/v1/branches/"+branchID.String(), false, &branch)
	if err != nil {
		return err
	}
	if !found || branch.ID != *branchID || branch.OrganizationID != orgID || !branch.Active {
		return apperr.Forbidden("branch is not active in this salon")
	}
	return nil
}

func (s *Service) branchDirectoryAssociations(ctx context.Context, orgID, branchID uuid.UUID) ([]uuid.UUID, []uuid.UUID, error) {
	if s.bookingURL == "" {
		return nil, nil, apperr.Internal(fmt.Errorf("booking service is not configured"))
	}
	// Cards are stored per organization. Use the existing booking records to
	// scope legacy and new cards alike; a master's current workplace is not
	// evidence that their client actually booked in that branch.
	q := url.Values{
		"organization_id": {orgID.String()},
		"from":            {"0001-01-01T00:00:00Z"},
		"to":              {"9999-12-31T23:59:59Z"},
		"status":          {"pending_confirmation", "confirmed", "in_progress", "completed", "cancelled_by_client", "cancelled_by_master", "cancelled_by_salon", "no_show"},
	}
	var out struct {
		Items []struct {
			ID             uuid.UUID `json:"id"`
			OrganizationID uuid.UUID `json:"organization_id"`
			BranchID       uuid.UUID `json:"branch_id"`
			ClientUserID   uuid.UUID `json:"client_user_id"`
		} `json:"items"`
	}
	found, err := s.readDirectoryJSON(ctx, s.bookingURL+"/v1/internal/appointments?"+q.Encode(), true, &out)
	if err != nil {
		return nil, nil, err
	}
	if !found || out.Items == nil {
		return nil, nil, apperr.Internal(fmt.Errorf("booking directory associations unavailable"))
	}
	seen := make(map[uuid.UUID]struct{})
	var clients, appointments []uuid.UUID
	for _, row := range out.Items {
		if row.OrganizationID != orgID || row.BranchID != branchID || row.ClientUserID == uuid.Nil || row.ID == uuid.Nil {
			continue
		}
		appointments = append(appointments, row.ID)
		if _, ok := seen[row.ClientUserID]; !ok {
			clients = append(clients, row.ClientUserID)
			seen[row.ClientUserID] = struct{}{}
		}
	}
	return clients, appointments, nil
}

func (s *Service) readDirectoryJSON(ctx context.Context, uri string, internal bool, dest any) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, uri, nil)
	if err != nil {
		return false, apperr.Internal(err)
	}
	if internal {
		req.Header.Set("X-Internal-Token", s.internalToken)
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return false, apperr.Internal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return false, nil
	}
	if resp.StatusCode != http.StatusOK {
		return false, apperr.Internal(fmt.Errorf("directory dependency status %d", resp.StatusCode))
	}
	if err := json.NewDecoder(resp.Body).Decode(dest); err != nil {
		return false, apperr.Internal(err)
	}
	return true, nil
}
