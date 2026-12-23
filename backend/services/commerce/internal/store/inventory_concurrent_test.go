package store

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/commerce/internal/domain"
)

func TestConcurrentFirstMasterLocation(t *testing.T) {
	st := commerceTestStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	org, owner := uuid.New(), uuid.New()
	t.Cleanup(func() {
		if _, err := st.pool.Exec(context.Background(), `DELETE FROM stock_locations WHERE organization_id=$1 AND owner_user_id=$2`, org, owner); err != nil {
			t.Error(err)
		}
	})

	type result struct {
		loc *domain.StockLocation
		err error
	}
	const requests = 12
	start := make(chan struct{})
	results := make(chan result, requests)
	for i := 0; i < requests; i++ {
		go func() {
			<-start
			loc, err := st.GetOrCreateMasterLocation(ctx, org, owner, "First stock")
			results <- result{loc, err}
		}()
	}
	close(start)
	rows := make([]result, requests)
	for i := range rows {
		rows[i] = <-results
	}
	saved, err := st.GetMasterLocation(ctx, org, owner)
	if err != nil || saved == nil || saved.OwnerUserID == nil || *saved.OwnerUserID != owner || saved.OrganizationID != org {
		t.Fatalf("stored location: %+v, %v", saved, err)
	}
	for i, r := range rows {
		if r.err != nil || r.loc == nil || r.loc.ID != saved.ID || !r.loc.CreatedAt.Equal(saved.CreatedAt) {
			t.Errorf("request %d returned %+v, %v; stored %+v", i, r.loc, r.err, saved)
		}
	}
}
