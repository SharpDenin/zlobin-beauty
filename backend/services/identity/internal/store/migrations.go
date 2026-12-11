package store

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/zlobin/zlobin-beauty/backend/services/identity/internal/domain"
)

type AccountMigrationListFilter struct {
	Status string
	Limit  int
	Offset int
}

func (s *Store) CreateAccountMigration(ctx context.Context, m domain.AccountMigration) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO account_migrations(
  id, status, source_url, comment, amount_rub, draft_user_id,
  claim_token_hash, claim_token_expires_at, claim_url, admin_notes,
  started_by, handed_off_by, claimed_at, created_at, updated_at
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
		m.ID, m.Status, m.SourceURL, m.Comment, m.AmountRub, m.DraftUserID,
		m.ClaimTokenHash, m.ClaimTokenExpiresAt, m.ClaimURL, m.AdminNotes,
		m.StartedBy, m.HandedOffBy, m.ClaimedAt, m.CreatedAt, m.UpdatedAt)
	return err
}

func scanAccountMigration(row pgx.Row) (*domain.AccountMigration, error) {
	var m domain.AccountMigration
	err := row.Scan(
		&m.ID, &m.Status, &m.SourceURL, &m.Comment, &m.AmountRub, &m.DraftUserID,
		&m.ClaimTokenHash, &m.ClaimTokenExpiresAt, &m.ClaimURL, &m.AdminNotes,
		&m.StartedBy, &m.HandedOffBy, &m.ClaimedAt, &m.CreatedAt, &m.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &m, nil
}

const accountMigrationCols = `
id, status, source_url, comment, amount_rub, draft_user_id,
claim_token_hash, claim_token_expires_at, claim_url, admin_notes,
started_by, handed_off_by, claimed_at, created_at, updated_at`

func (s *Store) GetAccountMigration(ctx context.Context, id uuid.UUID) (*domain.AccountMigration, error) {
	return scanAccountMigration(s.pool.QueryRow(ctx, `SELECT `+accountMigrationCols+` FROM account_migrations WHERE id=$1`, id))
}

func (s *Store) GetAccountMigrationByDraftUser(ctx context.Context, userID uuid.UUID) (*domain.AccountMigration, error) {
	return scanAccountMigration(s.pool.QueryRow(ctx,
		`SELECT `+accountMigrationCols+` FROM account_migrations WHERE draft_user_id=$1`, userID))
}

func (s *Store) GetAccountMigrationByClaimHash(ctx context.Context, hash string) (*domain.AccountMigration, error) {
	return scanAccountMigration(s.pool.QueryRow(ctx,
		`SELECT `+accountMigrationCols+` FROM account_migrations WHERE claim_token_hash=$1`, hash))
}

func (s *Store) ListAccountMigrations(ctx context.Context, f AccountMigrationListFilter) ([]domain.AccountMigration, error) {
	limit, offset := f.Limit, f.Offset
	if limit <= 0 {
		limit = 50
	}
	rows, err := s.pool.Query(ctx, `
SELECT `+accountMigrationCols+`
FROM account_migrations
WHERE ($1 = '' OR status = $1)
ORDER BY created_at DESC
LIMIT $2 OFFSET $3`, f.Status, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.AccountMigration
	for rows.Next() {
		m, err := scanAccountMigration(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *m)
	}
	return out, rows.Err()
}

func (s *Store) CountAccountMigrations(ctx context.Context, f AccountMigrationListFilter) (int, error) {
	var n int
	err := s.pool.QueryRow(ctx, `
SELECT count(*) FROM account_migrations WHERE ($1 = '' OR status = $1)`, f.Status).Scan(&n)
	return n, err
}

func (s *Store) UpdateAccountMigration(ctx context.Context, m domain.AccountMigration) error {
	_, err := s.pool.Exec(ctx, `
UPDATE account_migrations SET
  status=$2, source_url=$3, comment=$4, amount_rub=$5,
  claim_token_hash=$6, claim_token_expires_at=$7, claim_url=$8, admin_notes=$9,
  started_by=$10, handed_off_by=$11, claimed_at=$12, updated_at=$13
WHERE id=$1`,
		m.ID, m.Status, m.SourceURL, m.Comment, m.AmountRub,
		m.ClaimTokenHash, m.ClaimTokenExpiresAt, m.ClaimURL, m.AdminNotes,
		m.StartedBy, m.HandedOffBy, m.ClaimedAt, m.UpdatedAt)
	return err
}

func (s *Store) UpdateUserEmailAndPassword(ctx context.Context, userID uuid.UUID, email, passwordHash string, at time.Time) error {
	_, err := s.pool.Exec(ctx, `
UPDATE users SET email=$2, password_hash=$3, email_verified=$4, updated_at=$5 WHERE id=$1`,
		userID, email, passwordHash, false, at)
	return err
}

func (s *Store) UpdateUserDisplayName(ctx context.Context, userID uuid.UUID, name string, at time.Time) error {
	_, err := s.pool.Exec(ctx, `
UPDATE users SET display_name=$2, updated_at=$3 WHERE id=$1`, userID, name, at)
	return err
}
