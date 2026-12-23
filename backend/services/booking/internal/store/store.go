package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/tz"
)

type Store struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

const appointmentCols = `
id, organization_id, branch_id, master_user_id, client_user_id, service_id, service_name,
duration_minutes, price_minor, currency, status, COALESCE(cancel_reason, ''), starts_at, ends_at, created_at, updated_at,
occurrence_id, booking_mode, location_name, location_city, location_address, location_timezone,
COALESCE(work_mode, ''), work_mode_interval_id, chair_id, onsite_city_id, onsite_district_id, visit_group_id,
COALESCE(source, ''), COALESCE(booked_for_note, '')`

const slotConflictMsg = "Это время уже занято"

func mapAppointmentConflict(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && (pgErr.Code == pgerrcode.ExclusionViolation || pgErr.Code == "23P01") {
		return apperr.ConflictCode(apperr.CodeAppointmentTimeConflict, slotConflictMsg)
	}
	return err
}

func nullIfEmpty(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func (s *Store) ReplaceWorkingHours(ctx context.Context, masterUserID uuid.UUID, hours []domain.WorkingHours) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `DELETE FROM working_hours WHERE master_user_id=$1`, masterUserID); err != nil {
		return err
	}
	for _, h := range hours {
		if _, err := tx.Exec(ctx, `
INSERT INTO working_hours(id, master_user_id, weekday, start_minute, end_minute)
VALUES ($1,$2,$3,$4,$5)`, h.ID, h.MasterUserID, h.Weekday, h.StartMinute, h.EndMinute); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *Store) ListWorkingHours(ctx context.Context, masterUserID uuid.UUID) ([]domain.WorkingHours, error) {
	rows, err := s.pool.Query(ctx, `
SELECT id, master_user_id, weekday, start_minute, end_minute
FROM working_hours WHERE master_user_id=$1 ORDER BY weekday, start_minute`, masterUserID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.WorkingHours
	for rows.Next() {
		var h domain.WorkingHours
		if err := rows.Scan(&h.ID, &h.MasterUserID, &h.Weekday, &h.StartMinute, &h.EndMinute); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func (s *Store) ListScheduleExceptions(ctx context.Context, masterUserID uuid.UUID, from, to time.Time) ([]domain.ScheduleException, error) {
	rows, err := s.pool.Query(ctx, `
SELECT id, master_user_id, day, is_day_off, start_minute, end_minute, note, created_at
FROM schedule_exceptions
WHERE master_user_id=$1 AND day >= $2::date AND day <= $3::date
ORDER BY day`, masterUserID, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.ScheduleException
	for rows.Next() {
		var e domain.ScheduleException
		if err := rows.Scan(&e.ID, &e.MasterUserID, &e.Day, &e.IsDayOff, &e.StartMinute, &e.EndMinute, &e.Note, &e.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Store) GetScheduleException(ctx context.Context, masterUserID uuid.UUID, day time.Time) (*domain.ScheduleException, error) {
	row := s.pool.QueryRow(ctx, `
SELECT id, master_user_id, day, is_day_off, start_minute, end_minute, note, created_at
FROM schedule_exceptions
WHERE master_user_id=$1 AND day=$2::date`, masterUserID, day)
	var e domain.ScheduleException
	if err := row.Scan(&e.ID, &e.MasterUserID, &e.Day, &e.IsDayOff, &e.StartMinute, &e.EndMinute, &e.Note, &e.CreatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &e, nil
}

func (s *Store) UpsertScheduleException(ctx context.Context, e domain.ScheduleException) (*domain.ScheduleException, error) {
	row := s.pool.QueryRow(ctx, `
INSERT INTO schedule_exceptions(id, master_user_id, day, is_day_off, start_minute, end_minute, note, created_at)
VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8)
ON CONFLICT (master_user_id, day) DO UPDATE SET
  is_day_off=EXCLUDED.is_day_off,
  start_minute=EXCLUDED.start_minute,
  end_minute=EXCLUDED.end_minute,
  note=EXCLUDED.note
RETURNING id, master_user_id, day, is_day_off, start_minute, end_minute, note, created_at`,
		e.ID, e.MasterUserID, e.Day, e.IsDayOff, e.StartMinute, e.EndMinute, e.Note, e.CreatedAt)
	var out domain.ScheduleException
	if err := row.Scan(&out.ID, &out.MasterUserID, &out.Day, &out.IsDayOff, &out.StartMinute, &out.EndMinute, &out.Note, &out.CreatedAt); err != nil {
		return nil, err
	}
	return &out, nil
}

func (s *Store) DeleteScheduleException(ctx context.Context, masterUserID uuid.UUID, day time.Time) error {
	tag, err := s.pool.Exec(ctx, `
DELETE FROM schedule_exceptions WHERE master_user_id=$1 AND day=$2::date`, masterUserID, day)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return apperr.NotFound("schedule exception not found")
	}
	return nil
}

func (s *Store) ListAppointmentsInRange(ctx context.Context, masterUserID uuid.UUID, from, to time.Time) ([]domain.Appointment, error) {
	rows, err := s.pool.Query(ctx, `
SELECT `+appointmentCols+`
FROM appointments
WHERE master_user_id=$1
  AND status IN ('pending_confirmation','confirmed','in_progress')
  AND starts_at < $3 AND ends_at > $2
ORDER BY starts_at`, masterUserID, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAppointments(rows)
}

func (s *Store) CreateAppointment(ctx context.Context, a domain.Appointment) error {
	return retryAppointmentWrite(ctx, func() error { return insertAppointment(ctx, s.pool, a) })
}

// Two inserts can wait on each other while checking appointments_no_overlap.
// Only retry a transaction PostgreSQL explicitly aborted. A lost connection
// during commit is ambiguous, and notifications must stay outside the retry.
func retryAppointmentWrite(ctx context.Context, write func() error) error {
	for attempt := 0; attempt < 3; attempt++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := write()
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || (pgErr.Code != pgerrcode.DeadlockDetected && pgErr.Code != pgerrcode.SerializationFailure) {
			return err
		}
	}
	return apperr.ConflictCode(apperr.CodeAppointmentConcurrent, "Расписание изменилось. Обновите календарь и повторите попытку.")
}

func (s *Store) CreateAppointments(ctx context.Context, items []domain.Appointment) error {
	if len(items) == 0 {
		return nil
	}
	return retryAppointmentWrite(ctx, func() error { return s.createAppointmentsOnce(ctx, items) })
}

func (s *Store) createAppointmentsOnce(ctx context.Context, items []domain.Appointment) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	for _, a := range items {
		if err := insertAppointment(ctx, tx, a); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *Store) ListByVisitGroup(ctx context.Context, groupID uuid.UUID) ([]domain.Appointment, error) {
	rows, err := s.pool.Query(ctx, `
SELECT `+appointmentCols+`
FROM appointments WHERE visit_group_id=$1 ORDER BY starts_at`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAppointments(rows)
}

type appointmentExec interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
}

func insertAppointment(ctx context.Context, exec appointmentExec, a domain.Appointment) error {
	mode := a.BookingMode
	if mode == "" {
		mode = domain.BookingModeFlexible
	}
	zone := tz.Resolve(a.LocationTimezone, a.LocationCity)
	_, err := exec.Exec(ctx, `
INSERT INTO appointments(
  id, organization_id, branch_id, master_user_id, client_user_id, service_id, service_name,
  duration_minutes, price_minor, currency, status, starts_at, ends_at, created_at, updated_at,
  occurrence_id, booking_mode, location_name, location_city, location_address, location_timezone,
  work_mode, work_mode_interval_id, chair_id, onsite_city_id, onsite_district_id, visit_group_id,
  source, booked_for_note
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`,
		a.ID, a.OrganizationID, a.BranchID, a.MasterUserID, a.ClientUserID, a.ServiceID, a.ServiceName,
		a.DurationMinutes, a.PriceMinor, a.Currency, a.Status, a.StartsAt, a.EndsAt, a.CreatedAt, a.UpdatedAt,
		a.OccurrenceID, mode, a.LocationName, a.LocationCity, a.LocationAddress, zone,
		nullIfEmpty(a.WorkMode), a.WorkModeIntervalID, a.ChairID, a.OnsiteCityID, a.OnsiteDistrictID, a.VisitGroupID,
		a.Source, a.BookedForNote)
	if err != nil {
		return mapAppointmentConflict(err)
	}
	return nil
}

func (s *Store) GetAppointment(ctx context.Context, id uuid.UUID) (*domain.Appointment, error) {
	row := s.pool.QueryRow(ctx, `SELECT `+appointmentCols+` FROM appointments WHERE id=$1`, id)
	a, err := scanAppointment(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return a, nil
}

func (s *Store) HasClientMasterAppointment(ctx context.Context, masterID, clientID uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS(
  SELECT 1 FROM appointments
  WHERE master_user_id=$1 AND client_user_id=$2
)`, masterID, clientID).Scan(&ok)
	return ok, err
}

func (s *Store) MasterHasCompletedWithClient(ctx context.Context, masterID, clientID uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS(
  SELECT 1 FROM appointments
  WHERE master_user_id=$1 AND client_user_id=$2 AND status='completed'
)`, masterID, clientID).Scan(&ok)
	return ok, err
}

func (s *Store) ListCompletedForMasterClient(ctx context.Context, masterID, clientID uuid.UUID) ([]domain.Appointment, error) {
	rows, err := s.pool.Query(ctx, `
SELECT `+appointmentCols+`
FROM appointments
WHERE master_user_id=$1 AND client_user_id=$2 AND status='completed'
ORDER BY updated_at DESC, starts_at DESC
LIMIT 40`, masterID, clientID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAppointments(rows)
}

func (s *Store) SchemeFlagsByAppointmentIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]struct {
	Exists  bool
	Skipped bool
}, error) {
	out := map[uuid.UUID]struct {
		Exists  bool
		Skipped bool
	}{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx, `
SELECT appointment_id, skipped FROM appointment_service_schemes WHERE appointment_id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var skipped bool
		if err := rows.Scan(&id, &skipped); err != nil {
			return nil, err
		}
		out[id] = struct {
			Exists  bool
			Skipped bool
		}{Exists: true, Skipped: skipped}
	}
	return out, rows.Err()
}

func (s *Store) TransitionStatus(ctx context.Context, id uuid.UUID, from, to string, actor uuid.UUID, reason string, at time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `
UPDATE appointments SET status=$3, cancel_reason=CASE WHEN $3 LIKE 'cancelled%' OR $3='no_show' THEN $4 ELSE cancel_reason END, updated_at=$5
WHERE id=$1 AND status=$2`, id, from, to, reason, at)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return apperr.ConflictCode(apperr.CodeAppointmentConcurrent, "appointment status changed concurrently")
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO appointment_status_history(id, appointment_id, from_status, to_status, actor_user_id, reason, created_at)
VALUES ($1,$2,$3,$4,$5,$6,$7)`, idsNew(), id, from, to, actor, reason, at); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) Reschedule(ctx context.Context, id uuid.UUID, fromStatus string, starts, ends time.Time, actor uuid.UUID, at time.Time) error {
	return retryAppointmentWrite(ctx, func() error { return s.rescheduleOnce(ctx, id, fromStatus, starts, ends, actor, at) })
}

func (s *Store) rescheduleOnce(ctx context.Context, id uuid.UUID, fromStatus string, starts, ends time.Time, actor uuid.UUID, at time.Time) error {
	duration := int(ends.Sub(starts).Minutes())
	if duration < 1 {
		duration = 1
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `
UPDATE appointments SET starts_at=$3, ends_at=$4, duration_minutes=$5, updated_at=$6
WHERE id=$1 AND status=$2`, id, fromStatus, starts, ends, duration, at)
	if err != nil {
		return mapAppointmentConflict(err)
	}
	if tag.RowsAffected() == 0 {
		return apperr.ConflictCode(apperr.CodeAppointmentConcurrent, "appointment status changed concurrently")
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO appointment_status_history(id, appointment_id, from_status, to_status, actor_user_id, reason, created_at)
VALUES ($1,$2,$3,$3,$4,$5,$6)`, idsNew(), id, fromStatus, actor, "rescheduled", at); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) ListHistory(ctx context.Context, appointmentID uuid.UUID) ([]domain.StatusHistory, error) {
	rows, err := s.pool.Query(ctx, `
SELECT id, appointment_id, from_status, to_status, actor_user_id, reason, created_at
FROM appointment_status_history WHERE appointment_id=$1 ORDER BY created_at`, appointmentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.StatusHistory
	for rows.Next() {
		var h domain.StatusHistory
		if err := rows.Scan(&h.ID, &h.AppointmentID, &h.FromStatus, &h.ToStatus, &h.ActorUserID, &h.Reason, &h.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// UpdateStatus kept for backward compatibility during transition; prefer TransitionStatus.
func (s *Store) UpdateStatus(ctx context.Context, id uuid.UUID, status string, at time.Time) error {
	_, err := s.pool.Exec(ctx, `UPDATE appointments SET status=$2, updated_at=$3 WHERE id=$1`, id, status, at)
	return err
}

func idsNew() uuid.UUID {
	return uuid.Must(uuid.NewV7())
}

func (s *Store) ListForUser(ctx context.Context, userID uuid.UUID, asMaster bool, from, to *time.Time, hiddenOnly bool, status string) ([]domain.Appointment, error) {
	col := "client_user_id"
	if asMaster {
		col = "master_user_id"
	}
	hideSQL := ` AND NOT EXISTS (SELECT 1 FROM appointment_user_hides h WHERE h.appointment_id = appointments.id AND h.user_id = $1)`
	if hiddenOnly {
		hideSQL = ` AND EXISTS (SELECT 1 FROM appointment_user_hides h WHERE h.appointment_id = appointments.id AND h.user_id = $1)`
	}
	args := []any{userID, status}
	// The confirmation queue must include near-term appointments even when
	// more than 100 later appointments have already been scheduled.
	tail := ` ORDER BY starts_at DESC LIMIT 100`
	if from != nil && to != nil {
		tail = ` AND starts_at < $4 AND ends_at > $3 ORDER BY starts_at`
		args = append(args, from.UTC(), to.UTC())
	} else if status == domain.StatusPendingConfirmation {
		tail = ` ORDER BY starts_at`
	}
	rows, err := s.pool.Query(ctx, `
SELECT `+appointmentCols+`
FROM appointments
WHERE `+col+`=$1 AND ($2::text = '' OR status = $2)`+hideSQL+tail, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAppointments(rows)
}

func (s *Store) HideAppointmentForUser(ctx context.Context, appointmentID, userID uuid.UUID, at time.Time) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO appointment_user_hides(appointment_id, user_id, hidden_at)
VALUES ($1,$2,$3)
ON CONFLICT (appointment_id, user_id) DO UPDATE SET hidden_at=EXCLUDED.hidden_at`, appointmentID, userID, at)
	return err
}

func (s *Store) UnhideAppointmentForUser(ctx context.Context, appointmentID, userID uuid.UUID) error {
	_, err := s.pool.Exec(ctx, `
DELETE FROM appointment_user_hides WHERE appointment_id=$1 AND user_id=$2`, appointmentID, userID)
	return err
}

func (s *Store) IsAppointmentHiddenForUser(ctx context.Context, appointmentID, userID uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS(SELECT 1 FROM appointment_user_hides WHERE appointment_id=$1 AND user_id=$2)`, appointmentID, userID).Scan(&ok)
	return ok, err
}

func (s *Store) RecordAppointmentCardView(ctx context.Context, appointmentID, masterUserID uuid.UUID, clientCardID *uuid.UUID, at time.Time) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO appointment_card_views(appointment_id, master_user_id, client_card_id, viewed_at)
VALUES ($1,$2,$3,$4)
ON CONFLICT (appointment_id, master_user_id) DO UPDATE SET
  client_card_id = COALESCE(EXCLUDED.client_card_id, appointment_card_views.client_card_id),
  viewed_at = EXCLUDED.viewed_at`, appointmentID, masterUserID, clientCardID, at)
	return err
}

func (s *Store) HasAppointmentCardView(ctx context.Context, appointmentID, masterUserID uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS(
  SELECT 1 FROM appointment_card_views
  WHERE appointment_id=$1 AND master_user_id=$2
)`, appointmentID, masterUserID).Scan(&ok)
	return ok, err
}

func (s *Store) GetAppointmentCardViewID(ctx context.Context, appointmentID, masterUserID uuid.UUID) (*uuid.UUID, error) {
	var id *uuid.UUID
	err := s.pool.QueryRow(ctx, `
SELECT client_card_id FROM appointment_card_views
WHERE appointment_id=$1 AND master_user_id=$2`, appointmentID, masterUserID).Scan(&id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return id, nil
}

func (s *Store) MasterAppointmentOverlaps(ctx context.Context, masterUserID uuid.UUID, excludeID uuid.UUID, starts, ends time.Time) (bool, error) {
	var exists bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS (
  SELECT 1 FROM appointments
  WHERE master_user_id=$1
    AND id <> $2
    AND status IN ('pending_confirmation', 'confirmed', 'in_progress')
    AND starts_at < $4
    AND ends_at > $3
)`, masterUserID, excludeID, starts, ends).Scan(&exists)
	return exists, err
}

func scanAppointment(row pgx.Row) (*domain.Appointment, error) {
	var a domain.Appointment
	if err := row.Scan(
		&a.ID, &a.OrganizationID, &a.BranchID, &a.MasterUserID, &a.ClientUserID, &a.ServiceID, &a.ServiceName,
		&a.DurationMinutes, &a.PriceMinor, &a.Currency, &a.Status, &a.CancelReason, &a.StartsAt, &a.EndsAt, &a.CreatedAt, &a.UpdatedAt,
		&a.OccurrenceID, &a.BookingMode, &a.LocationName, &a.LocationCity, &a.LocationAddress, &a.LocationTimezone,
		&a.WorkMode, &a.WorkModeIntervalID, &a.ChairID, &a.OnsiteCityID, &a.OnsiteDistrictID, &a.VisitGroupID,
		&a.Source, &a.BookedForNote,
	); err != nil {
		return nil, err
	}
	return &a, nil
}

func scanAppointments(rows pgx.Rows) ([]domain.Appointment, error) {
	var out []domain.Appointment
	for rows.Next() {
		a, err := scanAppointment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

// ListByOrgInRange returns appointments for an organization overlapping [from, to).
// Statuses default to confirmed and in_progress for future demand forecasting.
func (s *Store) ListByOrgInRange(ctx context.Context, orgID uuid.UUID, from, to time.Time, statuses []string) ([]domain.Appointment, error) {
	return s.ListByOrgInRangeForViewer(ctx, orgID, uuid.Nil, from, to, statuses, false)
}

// ListByOrgInRangeForViewer excludes appointments hidden by viewer when viewer != Nil and excludeHidden.
func (s *Store) ListByOrgInRangeForViewer(ctx context.Context, orgID, viewer uuid.UUID, from, to time.Time, statuses []string, includeHidden bool) ([]domain.Appointment, error) {
	return s.ListByOrgInRangeForViewerBranch(ctx, orgID, viewer, from, to, statuses, includeHidden, nil)
}

// ListByOrgInRangeForViewerBranch optionally scopes to a single branch_id within the organization.
func (s *Store) ListByOrgInRangeForViewerBranch(ctx context.Context, orgID, viewer uuid.UUID, from, to time.Time, statuses []string, includeHidden bool, branchID *uuid.UUID) ([]domain.Appointment, error) {
	if len(statuses) == 0 {
		statuses = []string{domain.StatusConfirmed, domain.StatusInProgress}
	}
	hideSQL := ``
	branchSQL := ``
	args := []any{orgID, from, to, statuses}
	argN := 5
	if viewer != uuid.Nil {
		if includeHidden {
			hideSQL = fmt.Sprintf(` AND EXISTS (SELECT 1 FROM appointment_user_hides h WHERE h.appointment_id = appointments.id AND h.user_id = $%d)`, argN)
		} else {
			hideSQL = fmt.Sprintf(` AND NOT EXISTS (SELECT 1 FROM appointment_user_hides h WHERE h.appointment_id = appointments.id AND h.user_id = $%d)`, argN)
		}
		args = append(args, viewer)
		argN++
	}
	if branchID != nil && *branchID != uuid.Nil {
		branchSQL = fmt.Sprintf(` AND branch_id = $%d`, argN)
		args = append(args, *branchID)
	}
	rows, err := s.pool.Query(ctx, `
SELECT `+appointmentCols+`
FROM appointments
WHERE organization_id=$1
  AND status = ANY($4)
  AND starts_at < $3 AND ends_at > $2`+hideSQL+branchSQL+`
ORDER BY starts_at`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAppointments(rows)
}

// GetIdempotency returns a non-expired idempotency record for user+operation+key.
func (s *Store) GetIdempotency(ctx context.Context, key string, userID uuid.UUID, operation string) (*domain.IdempotencyRecord, error) {
	row := s.pool.QueryRow(ctx, `
SELECT key, user_id, operation, entity_id, response_status, expires_at
FROM idempotency_keys
WHERE key=$1 AND user_id=$2 AND operation=$3 AND expires_at > now()`, key, userID, operation)
	var rec domain.IdempotencyRecord
	if err := row.Scan(&rec.Key, &rec.UserID, &rec.Operation, &rec.EntityID, &rec.ResponseStatus, &rec.ExpiresAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &rec, nil
}

// PutIdempotency stores a successful create response entity id (24h TTL).
func (s *Store) PutIdempotency(ctx context.Context, key string, userID uuid.UUID, operation string, entityID uuid.UUID, responseStatus int) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO idempotency_keys(key, user_id, operation, entity_id, response_status, expires_at)
VALUES ($1,$2,$3,$4,$5, now() + interval '24 hours')
ON CONFLICT (key) DO NOTHING`, key, userID, operation, entityID, responseStatus)
	return err
}

// --- appointment photos ---

const appointmentPhotoCols = `id, appointment_id, media_id, kind, created_by, created_at`

func (s *Store) ListAppointmentPhotos(ctx context.Context, appointmentID uuid.UUID) ([]domain.AppointmentPhoto, error) {
	rows, err := s.pool.Query(ctx, `
SELECT `+appointmentPhotoCols+` FROM appointment_photos
WHERE appointment_id=$1 ORDER BY kind ASC, created_at ASC`, appointmentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.AppointmentPhoto
	for rows.Next() {
		var p domain.AppointmentPhoto
		if err := rows.Scan(&p.ID, &p.AppointmentID, &p.MediaID, &p.Kind, &p.CreatedBy, &p.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) CreateAppointmentPhoto(ctx context.Context, p domain.AppointmentPhoto) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO appointment_photos(id, appointment_id, media_id, kind, created_by, created_at)
VALUES ($1,$2,$3,$4,$5,$6)`,
		p.ID, p.AppointmentID, p.MediaID, p.Kind, p.CreatedBy, p.CreatedAt)
	return err
}

func (s *Store) GetAppointmentPhoto(ctx context.Context, id uuid.UUID) (*domain.AppointmentPhoto, error) {
	var p domain.AppointmentPhoto
	err := s.pool.QueryRow(ctx, `SELECT `+appointmentPhotoCols+` FROM appointment_photos WHERE id=$1`, id).
		Scan(&p.ID, &p.AppointmentID, &p.MediaID, &p.Kind, &p.CreatedBy, &p.CreatedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

func (s *Store) DeleteAppointmentPhoto(ctx context.Context, id uuid.UUID) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM appointment_photos WHERE id=$1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

func (s *Store) GetClientAutoConfirm(ctx context.Context, masterUserID, clientUserID uuid.UUID) (bool, error) {
	var auto bool
	err := s.pool.QueryRow(ctx, `
SELECT auto_confirm FROM master_client_settings
WHERE master_user_id=$1 AND client_user_id=$2`, masterUserID, clientUserID).Scan(&auto)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	return auto, nil
}

func (s *Store) SetClientAutoConfirm(ctx context.Context, masterUserID, clientUserID uuid.UUID, autoConfirm bool, now time.Time) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO master_client_settings(master_user_id, client_user_id, auto_confirm, created_at, updated_at)
VALUES ($1,$2,$3,$4,$4)
ON CONFLICT (master_user_id, client_user_id) DO UPDATE SET
  auto_confirm=EXCLUDED.auto_confirm,
  updated_at=EXCLUDED.updated_at`, masterUserID, clientUserID, autoConfirm, now)
	return err
}
