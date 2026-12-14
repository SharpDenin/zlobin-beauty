package store

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/shared/coworking"
)

// CoworkingBranches resolves all candidate branches and the viewer's salon memberships
// in one query. A missing branch simply has no result.
func (s *Store) CoworkingBranches(ctx context.Context, ids []uuid.UUID, actor uuid.UUID) ([]coworking.BranchStatus, error) {
	items := make([]coworking.BranchStatus, 0)
	if len(ids) == 0 {
		return items, nil
	}
	rows, err := s.pool.Query(ctx, `
SELECT b.id, b.organization_id, b.name, b.city, b.address_line, b.timezone,
       COALESCE(b.photo_media_id, (
           SELECT p.media_id FROM branch_photos p WHERE p.branch_id=b.id
           ORDER BY p.sort_order, p.created_at LIMIT 1
       )),
       b.facilities, b.facilities_other, b.consumables,
       b.active AND o.status='active', b.offers_coworking, b.chair_count, b.cabinet_count,
       EXISTS (
           SELECT 1 FROM memberships m
           WHERE m.organization_id=b.organization_id AND m.user_id=$2
             AND m.status='active' AND m.role IN ('owner', 'admin', 'master', 'staff')
       )
FROM branches b
JOIN organizations o ON o.id=b.organization_id
WHERE b.id=ANY($1) AND o.type IN ('salon', 'network')`, ids, actor)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item coworking.BranchStatus
		var facilities, consumables []byte
		b := &item.Branch
		if err := rows.Scan(&b.ID, &item.OrganizationID, &b.Name, &b.City, &b.AddressLine, &b.Timezone,
			&b.PhotoMediaID, &facilities, &b.FacilitiesOther, &consumables, &item.Active,
			&item.OffersCoworking, &item.ChairCount, &item.CabinetCount, &item.SameSalon); err != nil {
			return nil, err
		}
		// Treat malformed legacy profile fields as missing, not as a catalog-wide failure.
		if err := json.Unmarshal(facilities, &b.Facilities); err != nil || b.Facilities == nil {
			b.Facilities = map[string]bool{}
		}
		if err := json.Unmarshal(consumables, &b.Consumables); err != nil {
			b.Consumables = coworking.Consumables{}
		}
		if b.Consumables.Custom == nil {
			b.Consumables.Custom = []string{}
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
