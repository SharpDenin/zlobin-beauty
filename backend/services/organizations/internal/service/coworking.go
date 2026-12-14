package service

import (
	"context"
	"strings"

	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/coworking"
)

func validateCoworkingDetails(chairs, cabinets int, facilities map[string]bool, facilitiesOther string) error {
	if chairs < 1 && cabinets < 1 {
		return apperr.Validation("укажите количество кресел или кабинетов для коворкинга")
	}
	for _, on := range facilities {
		if on {
			return nil
		}
	}
	if strings.TrimSpace(facilitiesOther) == "" {
		return apperr.Validation("укажите состав помещения (санузел, подсобка и т.д.)")
	}
	return nil
}

func (s *Service) CoworkingBranches(ctx context.Context, lookup coworking.BranchLookup) ([]coworking.BranchStatus, error) {
	items, err := s.store.CoworkingBranches(ctx, lookup.BranchIDs, lookup.ActorID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	for i := range items {
		b := &items[i]
		b.Ready = b.Branch.PhotoMediaID != nil &&
			validateCoworkingDetails(b.ChairCount, b.CabinetCount, b.Branch.Facilities, b.Branch.FacilitiesOther) == nil
	}
	return items, nil
}
