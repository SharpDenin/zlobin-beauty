package store

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/shared/ids"
)

var (
	ErrOrganizationBranchesPending = errors.New("organization has branches pending closure")
	ErrBranchAlreadyInactive       = errors.New("branch is inactive without a close job")
	ErrOrganizationAlreadyClosed   = errors.New("organization is already closed")
)

const orgCloseAction = "organization.closed"

type branchCloseQueries interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func (s *Store) CountActiveBranches(ctx context.Context, orgID uuid.UUID) (int, error) {
	return countActiveBranches(ctx, s.pool, orgID)
}

func countActiveBranches(ctx context.Context, q branchCloseQueries, orgID uuid.UUID) (int, error) {
	var n int
	err := q.QueryRow(ctx, `
SELECT COUNT(*)::int FROM branches WHERE organization_id=$1 AND active=TRUE`, orgID).Scan(&n)
	return n, err
}

// CloseOrganization commits the salon, its memberships and the idempotent
// response together, after checking nothing was left unfinished by branch closes.
func (s *Store) CloseOrganization(ctx context.Context, actor uuid.UUID, result domain.OrgCloseResult, at time.Time) (*domain.OrgCloseResult, error) {
	orgID := result.OrganizationID
	result.Status = domain.OrganizationStatusClosed
	result.Published = false
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	status, err := lockOrganizationForClose(ctx, tx, orgID)
	if err != nil {
		return nil, err
	}
	if status == domain.OrganizationStatusClosed {
		return organizationCloseReceipt(ctx, tx, orgID, nil)
	}
	var pending bool
	if err := tx.QueryRow(ctx, `
SELECT EXISTS (
  SELECT 1
  FROM branches b
  LEFT JOIN LATERAL (
    SELECT status FROM branch_close_jobs WHERE branch_id=b.id
    ORDER BY `+branchCloseJobOrder+` LIMIT 1
  ) j ON TRUE
  WHERE b.organization_id=$1 AND (b.active OR j.status IN ('running', 'failed', 'blocked'))
)`, orgID).Scan(&pending); err != nil {
		return nil, err
	}
	if pending {
		return nil, ErrOrganizationBranchesPending
	}
	if _, err := tx.Exec(ctx, `
UPDATE organizations SET status=$2, published=FALSE, updated_at=$3 WHERE id=$1`,
		orgID, domain.OrganizationStatusClosed, at); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `
UPDATE memberships SET status='removed' WHERE organization_id=$1 AND status='active'`, orgID); err != nil {
		return nil, err
	}
	meta, err := json.Marshal(orgCloseCounts{result.BranchesClosed, result.CancelledAppointments})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO org_audit_events(id, organization_id, actor_user_id, action, entity_type, entity_id, meta, created_at)
VALUES ($1,$2,$3,$4,'organization',$2,$5::jsonb,$6)`, ids.New(), orgID, actor, orgCloseAction, string(meta), at); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &result, nil
}

type orgCloseCounts struct {
	BranchesClosed        int `json:"branches_closed"`
	CancelledAppointments int `json:"cancelled_appointments"`
}

// OrganizationCloseReceipt with an actor only returns that actor's own receipt.
// Closure removes the actor's membership, so an ordinary permission check alone
// cannot handle a retry after the successful response was lost.
func (s *Store) OrganizationCloseReceipt(ctx context.Context, orgID uuid.UUID, actor *uuid.UUID) (*domain.OrgCloseResult, error) {
	return organizationCloseReceipt(ctx, s.pool, orgID, actor)
}

func organizationCloseReceipt(ctx context.Context, q branchCloseQueries, orgID uuid.UUID, actor *uuid.UUID) (*domain.OrgCloseResult, error) {
	var raw []byte
	err := q.QueryRow(ctx, `
SELECT a.meta FROM org_audit_events a JOIN organizations o ON o.id=a.organization_id
WHERE o.id=$1 AND o.status='closed' AND a.action=$2 AND ($3::uuid IS NULL OR a.actor_user_id=$3)
ORDER BY a.created_at DESC LIMIT 1`, orgID, orgCloseAction, actor).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var counts orgCloseCounts
	if err := json.Unmarshal(raw, &counts); err != nil {
		return nil, err
	}
	return &domain.OrgCloseResult{
		OrganizationID: orgID, Status: domain.OrganizationStatusClosed,
		BranchesClosed: counts.BranchesClosed, CancelledAppointments: counts.CancelledAppointments,
	}, nil
}

func lockOrganizationForClose(ctx context.Context, tx pgx.Tx, orgID uuid.UUID) (string, error) {
	var status string
	err := tx.QueryRow(ctx, `SELECT status FROM organizations WHERE id=$1 FOR UPDATE`, orgID).Scan(&status)
	return status, err
}

// ClaimBranchClose writes the job and freezes an eligible branch in one
// transaction. Concurrent requests observe the same running/completed job.
func (s *Store) ClaimBranchClose(ctx context.Context, job domain.BranchCloseJob, staleBefore time.Time) (*domain.BranchCloseJob, bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback(ctx)

	status, err := lockOrganizationForClose(ctx, tx, job.OrganizationID)
	if err != nil {
		return nil, false, err
	}
	var active bool
	if err := tx.QueryRow(ctx, `
SELECT active FROM branches WHERE id=$1 AND organization_id=$2 FOR UPDATE`,
		job.BranchID, job.OrganizationID).Scan(&active); err != nil {
		return nil, false, err
	}
	latest, err := latestBranchCloseJob(ctx, tx, job.BranchID)
	if err != nil {
		return nil, false, err
	}
	if latest != nil && (latest.Status == domain.BranchCloseCompleted ||
		(latest.Status == domain.BranchCloseRunning && latest.UpdatedAt.After(staleBefore))) {
		return latest, false, nil
	}
	if status == domain.OrganizationStatusClosed {
		return nil, false, ErrOrganizationAlreadyClosed
	}
	if !active && latest == nil {
		return nil, false, ErrBranchAlreadyInactive
	}

	remaining, err := countActiveBranches(ctx, tx, job.OrganizationID)
	if err != nil {
		return nil, false, err
	}
	if active {
		remaining--
	}
	job.LastActiveBranch = remaining == 0
	if latest != nil {
		job.ID = latest.ID
		job.CreatedAt = latest.CreatedAt
		job.BookingResultJSON = latest.BookingResultJSON
		// updated_at doubles as the claim token. Never reuse it for another attempt.
		if !job.UpdatedAt.After(latest.UpdatedAt) {
			job.UpdatedAt = latest.UpdatedAt.Add(time.Microsecond)
		}
		if !active {
			job.ContactPhone, job.ContactSource = latest.ContactPhone, latest.ContactSource
			job.FutureAppointments, job.MastersAffected = latest.FutureAppointments, latest.MastersAffected
		}
	}
	if job.Status == domain.BranchCloseBlocked {
		job.CompletedAt = &job.UpdatedAt
	} else if active {
		if _, err := tx.Exec(ctx, `
UPDATE branches SET active=FALSE, published=FALSE, updated_at=$2 WHERE id=$1`,
			job.BranchID, job.UpdatedAt); err != nil {
			return nil, false, err
		}
	}
	if latest == nil {
		_, err = tx.Exec(ctx, `
INSERT INTO branch_close_jobs(
  id, branch_id, organization_id, actor_user_id, status, contact_phone, contact_source,
  future_appointments, masters_affected, last_active_branch, error_message, blockers_json,
  created_at, updated_at, completed_at
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)`,
			job.ID, job.BranchID, job.OrganizationID, job.ActorUserID, job.Status, job.ContactPhone, job.ContactSource,
			job.FutureAppointments, job.MastersAffected, job.LastActiveBranch, job.ErrorMessage,
			string(job.BlockersJSON), job.CreatedAt, job.UpdatedAt, job.CompletedAt)
	} else {
		_, err = tx.Exec(ctx, `
UPDATE branch_close_jobs SET
  actor_user_id=$2, status=$3, contact_phone=$4, contact_source=$5,
  future_appointments=$6, masters_affected=$7, last_active_branch=$8, error_message=$9,
  blockers_json=$10::jsonb, updated_at=$11, completed_at=$12
WHERE id=$1`,
			job.ID, job.ActorUserID, job.Status, job.ContactPhone, job.ContactSource, job.FutureAppointments,
			job.MastersAffected, job.LastActiveBranch, job.ErrorMessage, string(job.BlockersJSON), job.UpdatedAt, job.CompletedAt)
	}
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, false, err
	}
	return &job, true, nil
}

func (s *Store) SaveBranchBookingResult(ctx context.Context, job *domain.BranchCloseJob, result []byte) error {
	tag, err := s.pool.Exec(ctx, `
UPDATE branch_close_jobs SET booking_result=$3::jsonb WHERE id=$1 AND status='running' AND updated_at=$2`,
		job.ID, job.UpdatedAt, string(result))
	if err == nil && tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return err
}

func (s *Store) FailBranchClose(ctx context.Context, job *domain.BranchCloseJob, message string, at time.Time) error {
	tag, err := s.pool.Exec(ctx, `
UPDATE branch_close_jobs SET status='failed', error_message=$3, updated_at=$4, completed_at=$4
WHERE id=$1 AND status='running' AND updated_at=$2`, job.ID, job.UpdatedAt, message, at)
	if err == nil && tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return err
}

func (s *Store) CompleteBranchClose(ctx context.Context, job *domain.BranchCloseJob, result []byte, at time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := lockOrganizationForClose(ctx, tx, job.OrganizationID); err != nil {
		return err
	}
	remaining, err := countActiveBranches(ctx, tx, job.OrganizationID)
	if err != nil {
		return err
	}
	lastActive := job.LastActiveBranch && remaining == 0
	var unpublished bool
	if lastActive {
		tag, err := tx.Exec(ctx, `
UPDATE organizations SET published=FALSE, updated_at=$2 WHERE id=$1 AND published`,
			job.OrganizationID, at)
		if err != nil {
			return err
		}
		unpublished = tag.RowsAffected() > 0
	}
	tag, err := tx.Exec(ctx, `
UPDATE branch_close_jobs SET status='completed', last_active_branch=$3, org_unpublished=$4,
  result_json=$5::jsonb, updated_at=$6, completed_at=$6
WHERE id=$1 AND status='running' AND updated_at=$2`,
		job.ID, job.UpdatedAt, lastActive, unpublished, string(result), at)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	job.Status, job.LastActiveBranch, job.OrgUnpublished = domain.BranchCloseCompleted, lastActive, unpublished
	job.ResultJSON, job.UpdatedAt, job.CompletedAt = result, at, &at
	return nil
}

const branchCloseJobColumns = `id, branch_id, organization_id, actor_user_id, status, contact_phone, contact_source,
  future_appointments, masters_affected, last_active_branch, org_unpublished,
  error_message, blockers_json, result_json, booking_result, created_at, updated_at, completed_at`

// A legacy blocked attempt can have a later timestamp than the real job.
// Always observe or reclaim running work first. Once complete, closure is
// terminal and an old attempt must not trigger the side effects again.
const branchCloseJobOrder = `(status='running') DESC, (status='completed') DESC, updated_at DESC, created_at DESC, id DESC`

func (s *Store) GetBranchCloseJob(ctx context.Context, id uuid.UUID) (*domain.BranchCloseJob, error) {
	return scanCloseJob(s.pool.QueryRow(ctx, `
SELECT `+branchCloseJobColumns+`
FROM branch_close_jobs WHERE id=$1`, id))
}

func (s *Store) LatestBranchCloseJob(ctx context.Context, branchID uuid.UUID) (*domain.BranchCloseJob, error) {
	return latestBranchCloseJob(ctx, s.pool, branchID)
}

func latestBranchCloseJob(ctx context.Context, q branchCloseQueries, branchID uuid.UUID) (*domain.BranchCloseJob, error) {
	return scanCloseJob(q.QueryRow(ctx, `
SELECT `+branchCloseJobColumns+`
FROM branch_close_jobs WHERE branch_id=$1
ORDER BY `+branchCloseJobOrder+` LIMIT 1`, branchID))
}

func scanCloseJob(row pgx.Row) (*domain.BranchCloseJob, error) {
	var j domain.BranchCloseJob
	var blockers, result, bookingResult []byte
	err := row.Scan(
		&j.ID, &j.BranchID, &j.OrganizationID, &j.ActorUserID, &j.Status, &j.ContactPhone, &j.ContactSource,
		&j.FutureAppointments, &j.MastersAffected, &j.LastActiveBranch, &j.OrgUnpublished,
		&j.ErrorMessage, &blockers, &result, &bookingResult, &j.CreatedAt, &j.UpdatedAt, &j.CompletedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if len(blockers) == 0 {
		blockers = []byte("[]")
	}
	if len(result) == 0 {
		result = []byte("{}")
	}
	j.BlockersJSON = json.RawMessage(blockers)
	j.ResultJSON = json.RawMessage(result)
	j.BookingResultJSON = json.RawMessage(bookingResult)
	return &j, nil
}
