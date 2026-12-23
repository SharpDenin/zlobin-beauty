package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/ids"
)

const (
	branchCloseWorkTimeout = 45 * time.Second
	// A running claim outlives its bounded work context so a crashed worker
	// can be retried without overlapping a live attempt.
	branchCloseClaimTimeout = time.Minute
	branchCloseInterrupted  = "Закрытие было прервано. Повторите попытку."
)

// BranchClosePreflight gathers counts and blockers without mutating state.
func (s *Service) BranchClosePreflight(ctx context.Context, actor, branchID uuid.UUID) (*domain.BranchClosePreflight, error) {
	b, org, err := s.loadBranchForClose(ctx, actor, branchID)
	if err != nil {
		return nil, err
	}
	latest, err := s.store.LatestBranchCloseJob(ctx, branchID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	activeCount, err := s.store.CountActiveBranches(ctx, org.ID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return s.branchClosePreflight(ctx, b, org, latest, activeCount)
}

func (s *Service) branchCloseJobStatus(job *domain.BranchCloseJob) string {
	if job == nil {
		return ""
	}
	if job.Status == domain.BranchCloseRunning && !job.UpdatedAt.After(s.now().Add(-branchCloseClaimTimeout)) {
		return domain.BranchCloseFailed
	}
	return job.Status
}

func (s *Service) branchClosePreflight(ctx context.Context, b *domain.Branch, org *domain.Organization, latest *domain.BranchCloseJob, activeCount int) (*domain.BranchClosePreflight, error) {
	out := &domain.BranchClosePreflight{
		BranchID:         b.ID,
		BranchName:       b.Name,
		OrganizationID:   org.ID,
		OrganizationName: org.Name,
		Active:           b.Active,
		AlreadyClosed:    !b.Active,
		Blockers:         []domain.BranchCloseBlocker{},
	}
	if latest != nil {
		id := latest.ID
		out.LatestJobID = &id
		out.LatestJobStatus = s.branchCloseJobStatus(latest)
		out.LatestJobError = latest.ErrorMessage
		if latest.Status == domain.BranchCloseRunning && out.LatestJobStatus == domain.BranchCloseFailed {
			out.LatestJobError = branchCloseInterrupted
		}
		if latest.Status == domain.BranchCloseCompleted {
			out.CompletedJobID = &id
			out.ContactPhone = latest.ContactPhone
			out.ContactSource = latest.ContactSource
			out.FutureAppointments = latest.FutureAppointments
			out.MastersAffected = latest.MastersAffected
			out.LastActiveBranch = latest.LastActiveBranch
			out.WillUnpublishOrg = latest.OrgUnpublished
			out.CanClose = false
			out.ContactDisplay = contactDisplay(latest.ContactPhone, latest.ContactSource)
			return out, nil
		}
		if out.LatestJobStatus == domain.BranchCloseRunning {
			out.ContactPhone = latest.ContactPhone
			out.ContactSource = latest.ContactSource
			out.ContactDisplay = contactDisplay(latest.ContactPhone, latest.ContactSource)
			out.FutureAppointments = latest.FutureAppointments
			out.MastersAffected = latest.MastersAffected
			out.LastActiveBranch = latest.LastActiveBranch
			out.WillUnpublishOrg = out.LastActiveBranch && org.Published
			return out, nil
		}
	}
	if !b.Active && latest == nil {
		return out, nil
	}
	out.LastActiveBranch = activeCount == 0 || (b.Active && activeCount == 1)
	out.WillUnpublishOrg = out.LastActiveBranch && org.Published

	var phone, source string
	if latest != nil && (!b.Active || latest.ContactPhone != "" || latest.ContactSource != "") {
		phone, source = latest.ContactPhone, latest.ContactSource
	} else {
		phone, source = s.resolveCloseContact(ctx, org.ID, b)
	}
	out.ContactPhone = phone
	out.ContactSource = source
	out.ContactDisplay = contactDisplay(phone, source)

	booking, err := s.fetchBookingCloseStats(ctx, b.ID, org.ID)
	if err != nil {
		return nil, err
	}
	out.FutureAppointments = booking.FutureAppointments
	out.MastersAffected = booking.MastersAffected
	out.MastersPrivatePath = booking.MastersPrivatePath
	out.MastersUnlinkOnly = booking.MastersUnlinkOnly

	blockers, err := s.fetchCommerceBlockers(ctx, b.ID)
	if err != nil {
		return nil, err
	}
	out.Blockers = append(out.Blockers, blockers...)
	out.Blockers = append(out.Blockers, bookingLeaseBlockers(booking)...)
	out.CanClose = len(out.Blockers) == 0 && org.Status != domain.OrganizationStatusClosed
	return out, nil
}

// CloseBranch runs the synchronous close orchestration.
func (s *Service) CloseBranch(ctx context.Context, actor, branchID uuid.UUID) (*domain.BranchCloseJob, error) {
	b, org, err := s.loadBranchForClose(ctx, actor, branchID)
	if err != nil {
		return nil, err
	}
	latest, err := s.store.LatestBranchCloseJob(ctx, branchID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	switch s.branchCloseJobStatus(latest) {
	case domain.BranchCloseCompleted, domain.BranchCloseRunning:
		return latest, nil
	}
	if !b.Active && latest == nil {
		return nil, apperr.Conflict("branch is already inactive")
	}
	activeCount, err := s.store.CountActiveBranches(ctx, org.ID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	pre, err := s.branchClosePreflight(ctx, b, org, latest, activeCount)
	if err != nil {
		return nil, err
	}

	workCtx, cancel := context.WithTimeout(ctx, branchCloseWorkTimeout)
	defer cancel()
	now := s.now().UTC().Truncate(time.Microsecond)
	blockersRaw, _ := json.Marshal(pre.Blockers)
	proposed := domain.BranchCloseJob{
		ID: ids.New(), BranchID: b.ID, OrganizationID: org.ID, ActorUserID: actor,
		Status: domain.BranchCloseRunning, ContactPhone: pre.ContactPhone, ContactSource: pre.ContactSource,
		FutureAppointments: pre.FutureAppointments, MastersAffected: pre.MastersAffected,
		BlockersJSON: blockersRaw,
		CreatedAt:    now, UpdatedAt: now, ResultJSON: json.RawMessage(`{}`),
	}
	if len(pre.Blockers) > 0 {
		proposed.Status = domain.BranchCloseBlocked
		proposed.ErrorMessage = "есть незавершённые операции, мешающие закрытию"
	}
	job, claimed, err := s.store.ClaimBranchClose(workCtx, proposed, now.Add(-branchCloseClaimTimeout))
	if errors.Is(err, store.ErrBranchAlreadyInactive) || errors.Is(err, store.ErrOrganizationAlreadyClosed) {
		return nil, apperr.Conflict(err.Error())
	}
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if !claimed {
		return job, nil
	}
	if job.Status == domain.BranchCloseBlocked {
		return job, apperr.Conflict("branch close blocked by unfinished operations").WithDetails(map[string]any{
			"job_id": job.ID.String(), "blockers": pre.Blockers,
		})
	}
	return s.finishBranchClose(workCtx, job, b)
}

func (s *Service) finishBranchClose(ctx context.Context, job *domain.BranchCloseJob, b *domain.Branch) (*domain.BranchCloseJob, error) {
	var cancelRes bookingCloseResult
	if len(job.BookingResultJSON) != 0 {
		if err := json.Unmarshal(job.BookingResultJSON, &cancelRes); err != nil {
			return s.failBranchClose(ctx, job, "не удалось прочитать результат отмены записей", err)
		}
	} else {
		res, err := s.postBookingClose(ctx, b.ID, b.OrganizationID, job.ID, job.ContactPhone, job.ContactSource, b.Name)
		if err != nil {
			return s.failBranchClose(ctx, job, "ошибка отмены записей", err)
		}
		cancelRes = *res
		raw, _ := json.Marshal(res)
		if err := s.store.SaveBranchBookingResult(ctx, job, raw); err != nil {
			return s.failBranchClose(ctx, job, "не удалось сохранить результат отмены записей", err)
		}
	}

	if err := s.postMarketplaceClose(ctx, b.ID, b.OrganizationID, cancelRes.PrivateMasterUserIDs, cancelRes.UnlinkMasterUserIDs); err != nil {
		return s.failBranchClose(ctx, job, "ошибка обновления мастеров", err)
	}

	result, _ := json.Marshal(map[string]any{
		"cancelled_appointments": cancelRes.CancelledCount,
		"private_masters":        len(cancelRes.PrivateMasterUserIDs),
		"unlinked_masters":       len(cancelRes.UnlinkMasterUserIDs),
		"chairs_deactivated":     cancelRes.ChairsDeactivated,
		"intervals_cleared":      cancelRes.IntervalsCleared,
		"occurrences_cancelled":  cancelRes.OccurrencesCancelled,
	})
	if err := s.store.CompleteBranchClose(ctx, job, result, s.now().UTC()); err != nil {
		return s.failBranchClose(ctx, job, "не удалось завершить закрытие филиала", err)
	}
	return job, nil
}

func (s *Service) failBranchClose(ctx context.Context, job *domain.BranchCloseJob, message string, cause error) (*domain.BranchCloseJob, error) {
	// Closing can fail because the caller disconnected. Record the failure
	// with a separate bounded context so an ordinary retry can still resume it.
	failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	now := s.now().UTC()
	if err := s.store.FailBranchClose(failCtx, job, message, now); err != nil {
		cause = errors.Join(cause, fmt.Errorf("record branch close failure: %w", err))
	}
	job.Status, job.ErrorMessage, job.UpdatedAt, job.CompletedAt = domain.BranchCloseFailed, message, now, &now
	return job, apperr.Internal(fmt.Errorf("%s (branch %s, job %s): %w", message, job.BranchID, job.ID, cause)).
		WithDetails(map[string]any{"job_id": job.ID.String()})
}

func (s *Service) GetBranchCloseJob(ctx context.Context, actor, jobID uuid.UUID) (*domain.BranchCloseJob, error) {
	job, err := s.store.GetBranchCloseJob(ctx, jobID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if job == nil {
		return nil, apperr.NotFound("close job not found")
	}
	if err := s.requireOwnerAdmin(ctx, job.OrganizationID, actor); err != nil {
		return nil, err
	}
	if status := s.branchCloseJobStatus(job); status != job.Status {
		job.Status, job.ErrorMessage = status, branchCloseInterrupted
	}
	return job, nil
}

func (s *Service) loadBranchForClose(ctx context.Context, actor, branchID uuid.UUID) (*domain.Branch, *domain.Organization, error) {
	b, err := s.store.GetBranch(ctx, branchID)
	if err != nil {
		return nil, nil, apperr.Internal(err)
	}
	if b == nil {
		return nil, nil, apperr.NotFound("branch not found")
	}
	if err := s.requireOwnerAdmin(ctx, b.OrganizationID, actor); err != nil {
		return nil, nil, err
	}
	org, err := s.store.GetOrg(ctx, b.OrganizationID)
	if err != nil {
		return nil, nil, apperr.Internal(err)
	}
	if org == nil {
		return nil, nil, apperr.NotFound("organization not found")
	}
	return b, org, nil
}

func contactDisplay(phone, source string) string {
	phone = strings.TrimSpace(phone)
	if phone != "" {
		return phone
	}
	return "Свяжитесь с салоном через приложение"
}

func (s *Service) resolveCloseContact(ctx context.Context, orgID uuid.UUID, b *domain.Branch) (phone, source string) {
	members, err := s.store.ListMembershipsByOrg(ctx, orgID)
	if err != nil {
		if p := strings.TrimSpace(b.Phone); p != "" {
			return p, "branch"
		}
		return "", "none"
	}
	return s.selectCloseContact(ctx, members, b)
}

// selectCloseContact applies admin → owner → branch → none phone precedence.
func (s *Service) selectCloseContact(ctx context.Context, members []domain.Membership, b *domain.Branch) (phone, source string) {
	type cand struct {
		userID uuid.UUID
		at     time.Time
	}
	var admins, owners []cand
	for _, m := range members {
		if m.Status != "active" {
			continue
		}
		switch m.Role {
		case "admin":
			admins = append(admins, cand{m.UserID, m.CreatedAt})
		case "owner":
			owners = append(owners, cand{m.UserID, m.CreatedAt})
		}
	}
	sort.Slice(admins, func(i, j int) bool {
		if admins[i].at.Equal(admins[j].at) {
			return admins[i].userID.String() < admins[j].userID.String()
		}
		return admins[i].at.Before(admins[j].at)
	})
	sort.Slice(owners, func(i, j int) bool {
		if owners[i].at.Equal(owners[j].at) {
			return owners[i].userID.String() < owners[j].userID.String()
		}
		return owners[i].at.Before(owners[j].at)
	})
	for _, c := range admins {
		if p := s.identityPhone(ctx, c.userID); p != "" {
			return p, "admin"
		}
	}
	for _, c := range owners {
		if p := s.identityPhone(ctx, c.userID); p != "" {
			return p, "owner"
		}
	}
	if p := strings.TrimSpace(b.Phone); p != "" {
		return p, "branch"
	}
	return "", "none"
}

func (s *Service) identityPhone(ctx context.Context, userID uuid.UUID) string {
	if s.identityURL == "" || s.internalToken == "" {
		return ""
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.identityURL+"/v1/internal/users/"+userID.String(), nil)
	if err != nil {
		return ""
	}
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return ""
	}
	var u struct {
		Phone string `json:"phone"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&u); err != nil {
		return ""
	}
	return strings.TrimSpace(u.Phone)
}

type bookingCloseStats struct {
	FutureAppointments int `json:"future_appointments"`
	MastersAffected    int `json:"masters_affected"`
	MastersPrivatePath int `json:"masters_private_path"`
	MastersUnlinkOnly  int `json:"masters_unlink_only"`
	ActiveLeases       int `json:"active_leases"`
	RequestedLeases    int `json:"requested_leases"`
}

type bookingCloseResult struct {
	CancelledCount       int         `json:"cancelled_count"`
	PrivateMasterUserIDs []uuid.UUID `json:"private_master_user_ids"`
	UnlinkMasterUserIDs  []uuid.UUID `json:"unlink_master_user_ids"`
	ChairsDeactivated    int         `json:"chairs_deactivated"`
	IntervalsCleared     int         `json:"intervals_cleared"`
	OccurrencesCancelled int         `json:"occurrences_cancelled"`
}

func (s *Service) fetchBookingCloseStats(ctx context.Context, branchID, orgID uuid.UUID) (*bookingCloseStats, error) {
	if s.bookingURL == "" || s.internalToken == "" {
		return &bookingCloseStats{}, nil
	}
	url := fmt.Sprintf("%s/v1/internal/branches/%s/close-stats?organization_id=%s", s.bookingURL, branchID, orgID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return nil, apperr.Internal(fmt.Errorf("booking close-stats status %d: %s", resp.StatusCode, string(body)))
	}
	var out bookingCloseStats
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, apperr.Internal(err)
	}
	return &out, nil
}

func bookingLeaseBlockers(stats *bookingCloseStats) []domain.BranchCloseBlocker {
	if stats == nil {
		return nil
	}
	var out []domain.BranchCloseBlocker
	if stats.ActiveLeases > 0 {
		out = append(out, domain.BranchCloseBlocker{
			Code: "active_chair_leases", Label: "Активные аренды кресел", Count: stats.ActiveLeases, Href: "/salon/settings",
		})
	}
	if stats.RequestedLeases > 0 {
		out = append(out, domain.BranchCloseBlocker{
			Code: "requested_chair_leases", Label: "Заявки на аренду кресел", Count: stats.RequestedLeases, Href: "/salon/settings",
		})
	}
	return out
}

func (s *Service) fetchCommerceBlockers(ctx context.Context, branchID uuid.UUID) ([]domain.BranchCloseBlocker, error) {
	if s.commerceURL == "" || s.internalToken == "" {
		return nil, nil
	}
	url := fmt.Sprintf("%s/v1/internal/branches/%s/close-blockers", s.commerceURL, branchID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return nil, apperr.Internal(fmt.Errorf("commerce close-blockers status %d: %s", resp.StatusCode, string(body)))
	}
	var raw struct {
		Blockers []domain.BranchCloseBlocker `json:"blockers"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, apperr.Internal(err)
	}
	if raw.Blockers == nil {
		raw.Blockers = []domain.BranchCloseBlocker{}
	}
	return raw.Blockers, nil
}

func (s *Service) postBookingClose(ctx context.Context, branchID, orgID, jobID uuid.UUID, contactPhone, contactSource, branchName string) (*bookingCloseResult, error) {
	if s.bookingURL == "" || s.internalToken == "" {
		return &bookingCloseResult{}, nil
	}
	payload, _ := json.Marshal(map[string]any{
		"organization_id": orgID.String(),
		"job_id":          jobID.String(),
		"contact_phone":   contactPhone,
		"contact_source":  contactSource,
		"branch_name":     branchName,
		"reason":          domain.BranchCloseCancelReason,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.bookingURL+"/v1/internal/branches/"+branchID.String()+"/close", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("booking close status %d: %s", resp.StatusCode, string(body))
	}
	var out *bookingCloseResult
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("decode booking close result: %w", err)
	}
	if out == nil {
		return nil, errors.New("booking close result is null")
	}
	return out, nil
}

func (s *Service) postMarketplaceClose(ctx context.Context, branchID, orgID uuid.UUID, privateIDs, unlinkIDs []uuid.UUID) error {
	if s.marketplaceURL == "" || s.internalToken == "" {
		return nil
	}
	priv := make([]string, 0, len(privateIDs))
	for _, id := range privateIDs {
		priv = append(priv, id.String())
	}
	unlink := make([]string, 0, len(unlinkIDs))
	for _, id := range unlinkIDs {
		unlink = append(unlink, id.String())
	}
	payload, _ := json.Marshal(map[string]any{
		"organization_id":         orgID.String(),
		"private_master_user_ids": priv,
		"unlink_master_user_ids":  unlink,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.marketplaceURL+"/v1/internal/branches/"+branchID.String()+"/close", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
		return fmt.Errorf("marketplace close status %d: %s", resp.StatusCode, string(body))
	}
	return nil
}

// OrgClosePreflight includes branches frozen by an unfinished close, not just
// branches that are still active.
func (s *Service) OrgClosePreflight(ctx context.Context, actor, orgID uuid.UUID) (*domain.OrgClosePreflight, error) {
	if err := s.requireOwnerAdmin(ctx, orgID, actor); err != nil {
		if ae, ok := apperr.As(err); !ok || ae.Code != apperr.CodeForbidden {
			return nil, err
		}
		receipt, lookupErr := s.store.OrganizationCloseReceipt(ctx, orgID, &actor)
		if lookupErr != nil {
			return nil, apperr.Internal(lookupErr)
		}
		if receipt == nil {
			return nil, err
		}
	}
	org, err := s.store.GetOrg(ctx, orgID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if org == nil {
		return nil, apperr.NotFound("organization not found")
	}
	out := &domain.OrgClosePreflight{
		OrganizationID:   org.ID,
		OrganizationName: org.Name,
		Status:           org.Status,
		Published:        org.Published,
		AlreadyClosed:    org.Status == domain.OrganizationStatusClosed,
		Blockers:         []domain.BranchCloseBlocker{},
		Branches:         []domain.BranchClosePreflight{},
	}
	if out.AlreadyClosed {
		out.CanClose = false
		return out, nil
	}
	branches, err := s.store.ListBranches(ctx, orgID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	for _, b := range branches {
		if b.Active {
			out.ActiveBranches++
		}
	}

	seenBlocker := map[string]domain.BranchCloseBlocker{}
	for _, b := range branches {
		latest, err := s.store.LatestBranchCloseJob(ctx, b.ID)
		if err != nil {
			return nil, apperr.Internal(err)
		}
		if !b.Active && (latest == nil || latest.Status == domain.BranchCloseCompleted) {
			continue
		}
		pre, err := s.branchClosePreflight(ctx, &b, org, latest, out.ActiveBranches)
		if err != nil {
			return nil, err
		}
		out.Branches = append(out.Branches, *pre)
		out.FutureAppointments += pre.FutureAppointments
		out.MastersAffected += pre.MastersAffected
		blockers := pre.Blockers
		if pre.LatestJobStatus == domain.BranchCloseRunning {
			blockers = append(blockers, branchCloseInProgressBlocker())
		}
		for _, bl := range blockers {
			key := bl.Code + "|" + bl.Href
			if existing, ok := seenBlocker[key]; ok {
				existing.Count += bl.Count
				seenBlocker[key] = existing
				continue
			}
			seenBlocker[key] = bl
		}
	}
	for _, bl := range seenBlocker {
		out.Blockers = append(out.Blockers, bl)
	}
	sort.Slice(out.Blockers, func(i, j int) bool {
		if out.Blockers[i].Code == out.Blockers[j].Code {
			return out.Blockers[i].Href < out.Blockers[j].Href
		}
		return out.Blockers[i].Code < out.Blockers[j].Code
	})
	out.CanClose = len(out.Blockers) == 0
	return out, nil
}

func branchCloseInProgressBlocker() domain.BranchCloseBlocker {
	return domain.BranchCloseBlocker{Code: "branch_close_in_progress", Label: "Филиалы закрываются", Count: 1}
}

// CloseOrganization resumes any unfinished branch closes before soft-closing the salon.
func (s *Service) CloseOrganization(ctx context.Context, actor, orgID uuid.UUID) (*domain.OrgCloseResult, error) {
	pre, err := s.OrgClosePreflight(ctx, actor, orgID)
	if err != nil {
		return nil, err
	}
	if pre.AlreadyClosed {
		receipt, err := s.store.OrganizationCloseReceipt(ctx, orgID, nil)
		if err != nil {
			return nil, apperr.Internal(err)
		}
		if receipt != nil {
			return receipt, nil
		}
		return &domain.OrgCloseResult{
			OrganizationID: orgID,
			Status:         domain.OrganizationStatusClosed,
			Published:      false,
		}, nil
	}
	if !pre.CanClose {
		return nil, apperr.Conflict("organization close blocked by unfinished operations").WithDetails(map[string]any{
			"blockers": pre.Blockers,
		})
	}

	result := domain.OrgCloseResult{OrganizationID: orgID, Status: domain.OrganizationStatusClosed}
	for _, b := range pre.Branches {
		job, err := s.CloseBranch(ctx, actor, b.BranchID)
		if err != nil {
			return nil, err
		}
		if job.Status != domain.BranchCloseCompleted {
			return nil, apperr.Conflict("branch close is still in progress").WithDetails(map[string]any{
				"job_id": job.ID.String(), "blockers": []domain.BranchCloseBlocker{branchCloseInProgressBlocker()},
			})
		}
		result.BranchesClosed++
		var counts struct {
			CancelledAppointments int `json:"cancelled_appointments"`
		}
		if err := json.Unmarshal(job.ResultJSON, &counts); err != nil {
			return nil, apperr.Internal(fmt.Errorf("decode branch close result %s: %w", job.ID, err))
		}
		result.CancelledAppointments += counts.CancelledAppointments
	}

	receipt, err := s.store.CloseOrganization(ctx, actor, result, s.now().UTC())
	if errors.Is(err, store.ErrOrganizationBranchesPending) {
		return nil, apperr.Conflict("organization still has branches pending closure")
	}
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if receipt == nil {
		return &result, nil // already closed without a receipt (legacy data)
	}
	return receipt, nil
}
