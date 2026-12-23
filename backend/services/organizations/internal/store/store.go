package store

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/domain"
)

type Store struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

const orgCols = `id, name, description, type, status, published, logo_media_id, delivery_note, masters_see_client_contacts, city, address_line, created_by, created_at, updated_at`
const branchCols = `id, organization_id, name, city, address_line, phone, timezone, cancel_window_hours, auto_confirm, published,
pickup_enabled, latitude, longitude, working_hours_note, photo_media_id,
offers_coworking, chair_count, cabinet_count, facilities, facilities_other, consumables,
active, created_at, updated_at`

func scanOrg(row pgx.Row) (*domain.Organization, error) {
	var o domain.Organization
	if err := row.Scan(&o.ID, &o.Name, &o.Description, &o.Type, &o.Status, &o.Published, &o.LogoMediaID, &o.DeliveryNote, &o.MastersSeeClientContacts, &o.City, &o.AddressLine, &o.CreatedBy, &o.CreatedAt, &o.UpdatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &o, nil
}

func scanBranch(row pgx.Row) (*domain.Branch, error) {
	var b domain.Branch
	var facilitiesRaw, consumablesRaw []byte
	if err := row.Scan(&b.ID, &b.OrganizationID, &b.Name, &b.City, &b.AddressLine, &b.Phone, &b.Timezone,
		&b.CancelWindowHours, &b.AutoConfirm, &b.Published,
		&b.PickupEnabled, &b.Latitude, &b.Longitude, &b.WorkingHoursNote, &b.PhotoMediaID,
		&b.OffersCoworking, &b.ChairCount, &b.CabinetCount, &facilitiesRaw, &b.FacilitiesOther, &consumablesRaw,
		&b.Active, &b.CreatedAt, &b.UpdatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	b.Facilities = map[string]bool{}
	if len(facilitiesRaw) > 0 {
		_ = json.Unmarshal(facilitiesRaw, &b.Facilities)
	}
	if len(consumablesRaw) > 0 {
		_ = json.Unmarshal(consumablesRaw, &b.Consumables)
	}
	if b.Consumables.Custom == nil {
		b.Consumables.Custom = []string{}
	}
	return &b, nil
}

func encodeBranchJSON(b domain.Branch) (facilities []byte, consumables []byte, err error) {
	fac := b.Facilities
	if fac == nil {
		fac = map[string]bool{}
	}
	facilities, err = json.Marshal(fac)
	if err != nil {
		return nil, nil, err
	}
	consumables, err = json.Marshal(b.Consumables)
	if err != nil {
		return nil, nil, err
	}
	return facilities, consumables, nil
}

// CreateOrgWithOwner creates organization + owner membership atomically.
// When branch != nil it is inserted in the same transaction.
func (s *Store) CreateOrgWithOwner(ctx context.Context, org domain.Organization, branch *domain.Branch, membership domain.Membership) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, `
INSERT INTO organizations(id, name, description, type, status, published, logo_media_id, delivery_note, masters_see_client_contacts, city, address_line, created_by, created_at, updated_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, org.ID, org.Name, org.Description, org.Type, org.Status, org.Published, org.LogoMediaID, org.DeliveryNote, true, org.City, org.AddressLine, org.CreatedBy, org.CreatedAt, org.UpdatedAt)
	if err != nil {
		return err
	}
	if branch != nil {
		fac, cons, encErr := encodeBranchJSON(*branch)
		if encErr != nil {
			return encErr
		}
		_, err = tx.Exec(ctx, `
INSERT INTO branches(id, organization_id, name, city, address_line, phone, timezone, cancel_window_hours, auto_confirm, published,
pickup_enabled, latitude, longitude, working_hours_note, photo_media_id,
offers_coworking, chair_count, cabinet_count, facilities, facilities_other, consumables,
active, created_at, updated_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
			branch.ID, branch.OrganizationID, branch.Name, branch.City, branch.AddressLine, branch.Phone, branch.Timezone,
			branch.CancelWindowHours, branch.AutoConfirm, branch.Published,
			branch.PickupEnabled, branch.Latitude, branch.Longitude, branch.WorkingHoursNote, branch.PhotoMediaID,
			branch.OffersCoworking, branch.ChairCount, branch.CabinetCount, fac, branch.FacilitiesOther, cons,
			true, branch.CreatedAt, branch.UpdatedAt)
		if err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `
INSERT INTO memberships(id, organization_id, user_id, role, status, created_at)
VALUES ($1,$2,$3,$4,$5,$6)`, membership.ID, membership.OrganizationID, membership.UserID, membership.Role, membership.Status, membership.CreatedAt)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// CreateOrgWithBranchAndOwner keeps the legacy name for call sites that always pass a branch.
func (s *Store) CreateOrgWithBranchAndOwner(ctx context.Context, org domain.Organization, branch domain.Branch, membership domain.Membership) error {
	return s.CreateOrgWithOwner(ctx, org, &branch, membership)
}

func (s *Store) CreateBranch(ctx context.Context, branch domain.Branch) error {
	fac, cons, err := encodeBranchJSON(branch)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `
INSERT INTO branches(id, organization_id, name, city, address_line, phone, timezone, cancel_window_hours, auto_confirm, published,
pickup_enabled, latitude, longitude, working_hours_note, photo_media_id,
offers_coworking, chair_count, cabinet_count, facilities, facilities_other, consumables,
active, created_at, updated_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
		branch.ID, branch.OrganizationID, branch.Name, branch.City, branch.AddressLine, branch.Phone, branch.Timezone,
		branch.CancelWindowHours, branch.AutoConfirm, branch.Published,
		branch.PickupEnabled, branch.Latitude, branch.Longitude, branch.WorkingHoursNote, branch.PhotoMediaID,
		branch.OffersCoworking, branch.ChairCount, branch.CabinetCount, fac, branch.FacilitiesOther, cons,
		true, branch.CreatedAt, branch.UpdatedAt)
	return err
}

func (s *Store) ListMembershipsByUser(ctx context.Context, userID uuid.UUID) ([]domain.Membership, error) {
	rows, err := s.pool.Query(ctx, `
SELECT id, organization_id, user_id, role, status, created_at
FROM memberships WHERE user_id=$1 AND status='active' ORDER BY created_at`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.Membership
	for rows.Next() {
		var m domain.Membership
		if err := rows.Scan(&m.ID, &m.OrganizationID, &m.UserID, &m.Role, &m.Status, &m.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// DeactivateMembershipsForUser marks all active memberships for a user as removed (account deletion).
func (s *Store) DeactivateMembershipsForUser(ctx context.Context, userID uuid.UUID) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
UPDATE memberships SET status='removed' WHERE user_id=$1 AND status='active'`, userID)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (s *Store) GetOrg(ctx context.Context, id uuid.UUID) (*domain.Organization, error) {
	return scanOrg(s.pool.QueryRow(ctx, `SELECT `+orgCols+` FROM organizations WHERE id=$1`, id))
}

func (s *Store) UpdateOrg(ctx context.Context, org domain.Organization) error {
	tag, err := s.pool.Exec(ctx, `
UPDATE organizations SET name=$2, description=$3, published=$4, logo_media_id=$5, delivery_note=$6, masters_see_client_contacts=$7, updated_at=$8 WHERE id=$1`,
		org.ID, org.Name, org.Description, org.Published, org.LogoMediaID, org.DeliveryNote, org.MastersSeeClientContacts, org.UpdatedAt)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// ListPublishedSuppliers returns published supplier orgs with city from the first branch (by name).
func (s *Store) ListPublishedSuppliers(ctx context.Context) ([]domain.SupplierListItem, error) {
	rows, err := s.pool.Query(ctx, `
SELECT o.id, o.name, o.description, o.type, o.status, o.published, o.logo_media_id, o.delivery_note,
       o.masters_see_client_contacts, o.created_by, o.created_at, o.updated_at,
       COALESCE((SELECT b.city FROM branches b WHERE b.organization_id = o.id ORDER BY b.name LIMIT 1), '')
FROM organizations o
WHERE o.type = 'supplier' AND o.published = TRUE
ORDER BY o.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.SupplierListItem
	for rows.Next() {
		var item domain.SupplierListItem
		if err := rows.Scan(&item.ID, &item.Name, &item.Description, &item.Type, &item.Status, &item.Published,
			&item.LogoMediaID, &item.DeliveryNote, &item.MastersSeeClientContacts, &item.CreatedBy, &item.CreatedAt, &item.UpdatedAt, &item.City); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Store) GetPublishedSupplier(ctx context.Context, id uuid.UUID) (*domain.SupplierListItem, error) {
	row := s.pool.QueryRow(ctx, `
SELECT o.id, o.name, o.description, o.type, o.status, o.published, o.logo_media_id, o.delivery_note,
       o.masters_see_client_contacts, o.created_by, o.created_at, o.updated_at,
       COALESCE((SELECT b.city FROM branches b WHERE b.organization_id = o.id ORDER BY b.name LIMIT 1), '')
FROM organizations o
WHERE o.id = $1 AND o.type = 'supplier' AND o.published = TRUE`, id)
	var item domain.SupplierListItem
	if err := row.Scan(&item.ID, &item.Name, &item.Description, &item.Type, &item.Status, &item.Published,
		&item.LogoMediaID, &item.DeliveryNote, &item.MastersSeeClientContacts, &item.CreatedBy, &item.CreatedAt, &item.UpdatedAt, &item.City); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &item, nil
}

func (s *Store) ListBranches(ctx context.Context, orgID uuid.UUID) ([]domain.Branch, error) {
	rows, err := s.pool.Query(ctx, `
SELECT `+branchCols+`
FROM branches WHERE organization_id=$1 ORDER BY name`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.Branch
	for rows.Next() {
		b, err := scanBranch(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *b)
	}
	return out, rows.Err()
}

func (s *Store) HasMembership(ctx context.Context, orgID, userID uuid.UUID, roles ...string) (bool, error) {
	row := s.pool.QueryRow(ctx, `
SELECT EXISTS(
  SELECT 1 FROM memberships
  WHERE organization_id=$1 AND user_id=$2 AND status='active' AND role = ANY($3)
)`, orgID, userID, roles)
	var ok bool
	return ok, row.Scan(&ok)
}

func (s *Store) UpsertMembership(ctx context.Context, m domain.Membership) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO memberships(id, organization_id, user_id, role, status, created_at)
VALUES ($1,$2,$3,$4,$5,$6)
ON CONFLICT (organization_id, user_id, role) DO UPDATE SET status=EXCLUDED.status`,
		m.ID, m.OrganizationID, m.UserID, m.Role, m.Status, m.CreatedAt)
	return err
}

func (s *Store) GetBranch(ctx context.Context, id uuid.UUID) (*domain.Branch, error) {
	return scanBranch(s.pool.QueryRow(ctx, `SELECT `+branchCols+` FROM branches WHERE id=$1`, id))
}

func (s *Store) ListPickupBranches(ctx context.Context, city string) ([]domain.Branch, error) {
	var (
		rows pgx.Rows
		err  error
	)
	if city != "" {
		rows, err = s.pool.Query(ctx, `
SELECT `+branchCols+`
FROM branches
WHERE published = TRUE AND pickup_enabled = TRUE AND active = TRUE AND lower(city) = lower($1)
ORDER BY name`, city)
	} else {
		rows, err = s.pool.Query(ctx, `
SELECT `+branchCols+`
FROM branches
WHERE published = TRUE AND pickup_enabled = TRUE AND active = TRUE
ORDER BY city, name`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.Branch
	for rows.Next() {
		b, err := scanBranch(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *b)
	}
	return out, rows.Err()
}

func (s *Store) UpdateBranch(ctx context.Context, branch domain.Branch) error {
	fac, cons, err := encodeBranchJSON(branch)
	if err != nil {
		return err
	}
	// A profile loaded before closure must not reopen or republish the branch.
	tag, err := s.pool.Exec(ctx, `
UPDATE branches SET name=$2, city=$3, address_line=$4, phone=$5, timezone=$6, published=$7,
pickup_enabled=$8, latitude=$9, longitude=$10, working_hours_note=$11, photo_media_id=$12,
offers_coworking=$13, chair_count=$14, cabinet_count=$15, facilities=$16, facilities_other=$17, consumables=$18,
updated_at=$20
WHERE id=$1 AND active=$19`,
		branch.ID, branch.Name, branch.City, branch.AddressLine, branch.Phone, branch.Timezone, branch.Published,
		branch.PickupEnabled, branch.Latitude, branch.Longitude, branch.WorkingHoursNote, branch.PhotoMediaID,
		branch.OffersCoworking, branch.ChairCount, branch.CabinetCount, fac, branch.FacilitiesOther, cons,
		branch.Active, branch.UpdatedAt)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

func (s *Store) CountBranchPhotos(ctx context.Context, branchID uuid.UUID) (int, error) {
	var n int
	err := s.pool.QueryRow(ctx, `SELECT count(*) FROM branch_photos WHERE branch_id=$1`, branchID).Scan(&n)
	return n, err
}

// --- branch photos ---

const branchPhotoCols = `id, branch_id, media_id, sort_order, created_at`

func (s *Store) ListBranchPhotos(ctx context.Context, branchID uuid.UUID) ([]domain.BranchPhoto, error) {
	rows, err := s.pool.Query(ctx, `
SELECT `+branchPhotoCols+` FROM branch_photos
WHERE branch_id=$1 ORDER BY sort_order ASC, created_at ASC`, branchID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.BranchPhoto
	for rows.Next() {
		var p domain.BranchPhoto
		if err := rows.Scan(&p.ID, &p.BranchID, &p.MediaID, &p.SortOrder, &p.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) CreateBranchPhoto(ctx context.Context, p domain.BranchPhoto) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO branch_photos(id, branch_id, media_id, sort_order, created_at)
VALUES ($1,$2,$3,$4,$5)`,
		p.ID, p.BranchID, p.MediaID, p.SortOrder, p.CreatedAt)
	return err
}

func (s *Store) GetBranchPhoto(ctx context.Context, id uuid.UUID) (*domain.BranchPhoto, error) {
	var p domain.BranchPhoto
	err := s.pool.QueryRow(ctx, `SELECT `+branchPhotoCols+` FROM branch_photos WHERE id=$1`, id).
		Scan(&p.ID, &p.BranchID, &p.MediaID, &p.SortOrder, &p.CreatedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

func (s *Store) DeleteBranchPhoto(ctx context.Context, id uuid.UUID) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM branch_photos WHERE id=$1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}
