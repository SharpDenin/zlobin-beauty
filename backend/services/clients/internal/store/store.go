package store

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/domain"
)

type Store struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

const cardColumns = `id, organization_id, user_id, display_name, phone, email, preferences,
	photo_media_id, birth_date, loyalty_status, skin_type, skin_features, skin_photo_media_ids, general_notes, allergies,
	created_at, updated_at`

// UpsertCardAndVisit gets-or-creates the client card for (organization_id, user_id)
// and idempotently inserts the visit row (unique on appointment_id). The
// returned bool reports whether a new visit row was actually inserted.
func (s *Store) UpsertCardAndVisit(ctx context.Context, card domain.ClientCard, visit domain.Visit) (*domain.ClientCard, *domain.Visit, bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, nil, false, err
	}
	defer tx.Rollback(ctx)

	outCard, err := scanCard(tx.QueryRow(ctx, `
INSERT INTO client_cards(id, organization_id, user_id, display_name, phone, email, preferences, created_at, updated_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
ON CONFLICT (organization_id, user_id) DO UPDATE SET
  display_name = CASE WHEN EXCLUDED.display_name <> '' AND EXCLUDED.display_name <> 'Клиент' THEN EXCLUDED.display_name ELSE client_cards.display_name END,
  phone = COALESCE(EXCLUDED.phone, client_cards.phone),
  email = COALESCE(EXCLUDED.email, client_cards.email),
  updated_at = EXCLUDED.updated_at
RETURNING `+cardColumns,
		card.ID, card.OrganizationID, card.UserID, card.DisplayName, card.Phone, card.Email, card.Preferences, card.CreatedAt, card.UpdatedAt,
	))
	if err != nil || outCard == nil {
		return nil, nil, false, err
	}

	visit.ClientCardID = outCard.ID
	tag, err := tx.Exec(ctx, `
INSERT INTO visits(id, client_card_id, appointment_id, organization_id, master_user_id, service_name, price_minor, currency, started_at, completed_at, created_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
ON CONFLICT (appointment_id) DO NOTHING`,
		visit.ID, visit.ClientCardID, visit.AppointmentID, visit.OrganizationID, visit.MasterUserID, visit.ServiceName, visit.PriceMinor, visit.Currency, visit.StartedAt, visit.CompletedAt, visit.CreatedAt)
	if err != nil {
		return nil, nil, false, err
	}
	created := tag.RowsAffected() > 0

	outVisit, err := s.getVisitByAppointmentTx(ctx, tx, visit.AppointmentID)
	if err != nil {
		return nil, nil, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, nil, false, err
	}
	return outCard, outVisit, created, nil
}

func (s *Store) getVisitByAppointmentTx(ctx context.Context, tx pgx.Tx, appointmentID uuid.UUID) (*domain.Visit, error) {
	row := tx.QueryRow(ctx, `
SELECT id, client_card_id, appointment_id, organization_id, master_user_id, service_name, price_minor, currency, started_at, completed_at, created_at
FROM visits WHERE appointment_id=$1`, appointmentID)
	return scanVisit(row)
}

func (s *Store) GetCard(ctx context.Context, id uuid.UUID) (*domain.ClientCard, error) {
	return scanCard(s.pool.QueryRow(ctx, `SELECT `+cardColumns+` FROM client_cards WHERE id=$1`, id))
}

// ListCardsForUser returns the card(s) owned by the given user (as a client).
func (s *Store) ListCardsForUser(ctx context.Context, userID uuid.UUID) ([]domain.ClientCard, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+cardColumns+` FROM client_cards WHERE user_id=$1 ORDER BY updated_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanCards(rows)
}

// ListCardsForOrganization optionally restricts the result to clients already
// associated with a branch. A nil clientIDs slice means organization-wide.
func (s *Store) ListCardsForOrganization(ctx context.Context, orgID uuid.UUID, clientIDs []uuid.UUID) ([]domain.ClientCard, error) {
	rows, err := s.pool.Query(ctx, `
SELECT `+cardColumns+`
FROM client_cards
WHERE organization_id=$1 AND ($2::uuid[] IS NULL OR user_id=ANY($2))
ORDER BY updated_at DESC, id`, orgID, clientIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanCards(rows)
}

// ListCardsForMaster returns the client cards the given master has served,
// optionally filtered to a single organization.
func (s *Store) ListCardsForMaster(ctx context.Context, masterUserID uuid.UUID, orgID *uuid.UUID) ([]domain.ClientCard, error) {
	rows, err := s.pool.Query(ctx, `
SELECT DISTINCT ON (c.id) `+prefixedCardColumns("c")+`
FROM client_cards c
JOIN visits v ON v.client_card_id = c.id
WHERE v.master_user_id=$1 AND ($2::uuid IS NULL OR c.organization_id=$2)
ORDER BY c.id, c.updated_at DESC`, masterUserID, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cards, err := scanCards(rows)
	if err != nil {
		return nil, err
	}
	// Re-sort by updated_at desc for UI (DISTINCT ON required id-first order).
	for i := 0; i < len(cards); i++ {
		for j := i + 1; j < len(cards); j++ {
			if cards[j].UpdatedAt.After(cards[i].UpdatedAt) {
				cards[i], cards[j] = cards[j], cards[i]
			}
		}
	}
	return cards, nil
}

func prefixedCardColumns(alias string) string {
	return alias + `.id, ` + alias + `.organization_id, ` + alias + `.user_id, ` + alias + `.display_name, ` +
		alias + `.phone, ` + alias + `.email, ` + alias + `.preferences, ` +
		alias + `.photo_media_id, ` + alias + `.birth_date, ` + alias + `.loyalty_status, ` +
		alias + `.skin_type, ` + alias + `.skin_features, ` + alias + `.skin_photo_media_ids, ` +
		alias + `.general_notes, ` + alias + `.allergies, ` + alias + `.created_at, ` + alias + `.updated_at`
}

func (s *Store) UpdateCardProfile(ctx context.Context, card domain.ClientCard) (*domain.ClientCard, error) {
	skinIDs := card.SkinPhotoMediaIDs
	if len(skinIDs) == 0 {
		skinIDs = []byte("[]")
	}
	return scanCard(s.pool.QueryRow(ctx, `
UPDATE client_cards SET
  display_name=$2, phone=$3, email=$4, preferences=$5,
  photo_media_id=$6, birth_date=$7, loyalty_status=$8,
  skin_type=$9, skin_features=$10, skin_photo_media_ids=$11, general_notes=$12, allergies=$13,
  updated_at=$14
WHERE id=$1
RETURNING `+cardColumns,
		card.ID, card.DisplayName, card.Phone, card.Email, card.Preferences,
		card.PhotoMediaID, card.BirthDate, card.LoyaltyStatus,
		card.SkinType, card.SkinFeatures, skinIDs, card.GeneralNotes, card.Allergies, card.UpdatedAt,
	))
}

func (s *Store) GrantMasterCardAccess(ctx context.Context, cardID, masterUserID uuid.UUID, at time.Time) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO client_card_master_grants(client_card_id, master_user_id, granted_at)
VALUES ($1,$2,$3)
ON CONFLICT (client_card_id, master_user_id) DO NOTHING`, cardID, masterUserID, at)
	return err
}

func (s *Store) MasterHasCardGrant(ctx context.Context, cardID, masterUserID uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS(
  SELECT 1 FROM client_card_master_grants
  WHERE client_card_id=$1 AND master_user_id=$2
)`, cardID, masterUserID).Scan(&ok)
	return ok, err
}

func (s *Store) ListNotesForCard(ctx context.Context, cardID uuid.UUID) ([]domain.VisitNoteView, error) {
	rows, err := s.pool.Query(ctx, `
SELECT n.id, n.visit_id, n.author_user_id, n.body, n.created_at, v.service_name, v.completed_at
FROM visit_notes n
JOIN visits v ON v.id = n.visit_id
WHERE v.client_card_id=$1
ORDER BY n.created_at DESC`, cardID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.VisitNoteView
	for rows.Next() {
		var n domain.VisitNoteView
		if err := rows.Scan(&n.ID, &n.VisitID, &n.AuthorUserID, &n.Body, &n.CreatedAt, &n.ServiceName, &n.CompletedAt); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

type VisitStats struct {
	VisitCount   int
	FirstVisitAt *time.Time
	LastVisitAt  *time.Time
}

// A nil appointmentIDs slice counts all visits on the requested cards.
func (s *Store) VisitStatsForCards(ctx context.Context, cardIDs, appointmentIDs []uuid.UUID) (map[uuid.UUID]VisitStats, error) {
	out := make(map[uuid.UUID]VisitStats, len(cardIDs))
	if len(cardIDs) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx, `
SELECT client_card_id, COUNT(*)::int, MIN(completed_at), MAX(completed_at)
FROM visits
WHERE client_card_id = ANY($1) AND ($2::uuid[] IS NULL OR appointment_id=ANY($2))
GROUP BY client_card_id`, cardIDs, appointmentIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var st VisitStats
		if err := rows.Scan(&id, &st.VisitCount, &st.FirstVisitAt, &st.LastVisitAt); err != nil {
			return nil, err
		}
		out[id] = st
	}
	return out, rows.Err()
}

func (s *Store) GetVisitByAppointment(ctx context.Context, appointmentID uuid.UUID) (*domain.Visit, error) {
	row := s.pool.QueryRow(ctx, `
SELECT id, client_card_id, appointment_id, organization_id, master_user_id, service_name, price_minor, currency, started_at, completed_at, created_at
FROM visits WHERE appointment_id=$1`, appointmentID)
	return scanVisit(row)
}

func (s *Store) MasterHasVisitOnCard(ctx context.Context, cardID, masterUserID uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM visits WHERE client_card_id=$1 AND master_user_id=$2)`, cardID, masterUserID).Scan(&ok)
	return ok, err
}

func (s *Store) ListVisits(ctx context.Context, cardID uuid.UUID) ([]domain.Visit, error) {
	rows, err := s.pool.Query(ctx, `
SELECT id, client_card_id, appointment_id, organization_id, master_user_id, service_name, price_minor, currency, started_at, completed_at, created_at
FROM visits WHERE client_card_id=$1 ORDER BY completed_at DESC`, cardID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.Visit
	for rows.Next() {
		var v domain.Visit
		if err := rows.Scan(&v.ID, &v.ClientCardID, &v.AppointmentID, &v.OrganizationID, &v.MasterUserID, &v.ServiceName, &v.PriceMinor, &v.Currency, &v.StartedAt, &v.CompletedAt, &v.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *Store) GetVisit(ctx context.Context, id uuid.UUID) (*domain.Visit, error) {
	row := s.pool.QueryRow(ctx, `
SELECT id, client_card_id, appointment_id, organization_id, master_user_id, service_name, price_minor, currency, started_at, completed_at, created_at
FROM visits WHERE id=$1`, id)
	return scanVisit(row)
}

func (s *Store) CreateNote(ctx context.Context, n domain.VisitNote) error {
	_, err := s.pool.Exec(ctx, `INSERT INTO visit_notes(id, visit_id, author_user_id, body, created_at) VALUES ($1,$2,$3,$4,$5)`,
		n.ID, n.VisitID, n.AuthorUserID, n.Body, n.CreatedAt)
	return err
}

func (s *Store) CreateFormula(ctx context.Context, f domain.ColorFormula) error {
	components := f.Components
	if len(components) == 0 {
		components = []byte("[]")
	}
	_, err := s.pool.Exec(ctx, `
INSERT INTO color_formulas(id, client_card_id, visit_id, name, brand, components, oxidizer, ratio, comment, created_by, created_at, omit_formula)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
		f.ID, f.ClientCardID, f.VisitID, f.Name, f.Brand, components, f.Oxidizer, f.Ratio, f.Comment, f.CreatedBy, f.CreatedAt, f.OmitFormula)
	return err
}

func (s *Store) SetFormulaRepeat(ctx context.Context, cardID, actor, formulaID uuid.UUID, requested bool) (bool, error) {
	tag, err := s.pool.Exec(ctx, `
UPDATE color_formulas SET repeat_requested = $4
WHERE client_card_id = $1 AND id = $3
  AND EXISTS (SELECT 1 FROM client_cards WHERE id = $1 AND user_id = $2)
  AND id = (SELECT id FROM color_formulas WHERE client_card_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1)`,
		cardID, actor, formulaID, requested)
	return tag.RowsAffected() == 1, err
}

func (s *Store) ListFormulas(ctx context.Context, cardID uuid.UUID) ([]domain.ColorFormula, error) {
	rows, err := s.pool.Query(ctx, `
SELECT id, client_card_id, visit_id, name, brand, components, oxidizer, ratio, comment, created_by, created_at, omit_formula, repeat_requested
FROM color_formulas WHERE client_card_id=$1 ORDER BY created_at DESC, id DESC`, cardID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.ColorFormula
	for rows.Next() {
		var f domain.ColorFormula
		var comps []byte
		if err := rows.Scan(&f.ID, &f.ClientCardID, &f.VisitID, &f.Name, &f.Brand, &comps, &f.Oxidizer, &f.Ratio, &f.Comment, &f.CreatedBy, &f.CreatedAt, &f.OmitFormula, &f.RepeatRequested); err != nil {
			return nil, err
		}
		f.Components = comps
		out = append(out, f)
	}
	return out, rows.Err()
}

func (s *Store) UpsertConsent(ctx context.Context, c domain.Consent) (*domain.Consent, error) {
	var out domain.Consent
	err := s.pool.QueryRow(ctx, `
INSERT INTO consents(id, client_card_id, consent_type, granted, created_at)
VALUES ($1,$2,$3,$4,$5)
ON CONFLICT (client_card_id, consent_type) DO UPDATE SET granted=EXCLUDED.granted
RETURNING id, client_card_id, consent_type, granted, created_at`,
		c.ID, c.ClientCardID, c.ConsentType, c.Granted, c.CreatedAt,
	).Scan(&out.ID, &out.ClientCardID, &out.ConsentType, &out.Granted, &out.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func scanCard(row pgx.Row) (*domain.ClientCard, error) {
	var c domain.ClientCard
	if err := row.Scan(
		&c.ID, &c.OrganizationID, &c.UserID, &c.DisplayName, &c.Phone, &c.Email, &c.Preferences,
		&c.PhotoMediaID, &c.BirthDate, &c.LoyaltyStatus, &c.SkinType, &c.SkinFeatures, &c.SkinPhotoMediaIDs, &c.GeneralNotes, &c.Allergies,
		&c.CreatedAt, &c.UpdatedAt,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if len(c.SkinPhotoMediaIDs) == 0 {
		c.SkinPhotoMediaIDs = []byte("[]")
	}
	return &c, nil
}

func scanCards(rows pgx.Rows) ([]domain.ClientCard, error) {
	var out []domain.ClientCard
	for rows.Next() {
		var c domain.ClientCard
		if err := rows.Scan(
			&c.ID, &c.OrganizationID, &c.UserID, &c.DisplayName, &c.Phone, &c.Email, &c.Preferences,
			&c.PhotoMediaID, &c.BirthDate, &c.LoyaltyStatus, &c.SkinType, &c.SkinFeatures, &c.SkinPhotoMediaIDs, &c.GeneralNotes, &c.Allergies,
			&c.CreatedAt, &c.UpdatedAt,
		); err != nil {
			return nil, err
		}
		if len(c.SkinPhotoMediaIDs) == 0 {
			c.SkinPhotoMediaIDs = []byte("[]")
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func scanVisit(row pgx.Row) (*domain.Visit, error) {
	var v domain.Visit
	if err := row.Scan(&v.ID, &v.ClientCardID, &v.AppointmentID, &v.OrganizationID, &v.MasterUserID, &v.ServiceName, &v.PriceMinor, &v.Currency, &v.StartedAt, &v.CompletedAt, &v.CreatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &v, nil
}
