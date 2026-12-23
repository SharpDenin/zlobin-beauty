package service

import (
	"context"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zlobin/zlobin-beauty/backend/services/marketplace/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/marketplace/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
)

// Hold the first transaction after its overlap check, before PostgreSQL sees
// the INSERT. A competing transaction can now commit against the same snapshot.
type interestInsertBarrier struct {
	held    atomic.Bool
	waiting chan struct{}
	release chan struct{}
}

func (b *interestInsertBarrier) TraceQueryStart(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryStartData) context.Context {
	if strings.Contains(q.SQL, "INSERT INTO model_request_interests") && b.held.CompareAndSwap(false, true) {
		close(b.waiting)
		select {
		case <-b.release:
		case <-ctx.Done():
		}
	}
	return ctx
}

func (*interestInsertBarrier) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestModelInterestConcurrentInsert(t *testing.T) {
	dsn := os.Getenv("MARKETPLACE_DATABASE_URL")
	if dsn == "" {
		t.Skip("set MARKETPLACE_DATABASE_URL to the migrated test database")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	barrier := &interestInsertBarrier{waiting: make(chan struct{}), release: make(chan struct{})}
	cfg.ConnConfig.Tracer = barrier
	cfg.MaxConns = max(2, cfg.MaxConns)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	st := store.New(pool)
	svc := New(st)
	client, master, winner, loser := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	now := time.Now().UTC()
	for _, id := range []uuid.UUID{winner, loser} {
		err := st.InsertModelRequest(ctx, domain.ModelRequest{
			ID: id, MasterUserID: master, Title: "Concurrency test", Category: "Color", City: "Krasnoyarsk",
			StartsAt: now.Add(time.Hour), EndsAt: now.Add(2 * time.Hour), Timezone: "Asia/Krasnoyarsk",
			Status: domain.StatusPublished, Capacity: 1, CreatedAt: now, UpdatedAt: now,
		})
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if _, err := pool.Exec(t.Context(), "DELETE FROM model_requests WHERE id=$1 AND master_user_id=$2", id, master); err != nil {
				t.Error(err)
			}
		}()
	}

	result := make(chan error, 1)
	go func() { result <- svc.AddModelRequestInterest(ctx, loser, client) }()
	select {
	case <-barrier.waiting:
	case err := <-result:
		t.Fatalf("first transaction finished before insert: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	err = svc.AddModelRequestInterest(ctx, winner, client)
	close(barrier.release)
	loserErr := <-result
	if err != nil {
		t.Fatalf("winning request: %v", err)
	}
	if ae, ok := apperr.As(loserErr); !ok || ae.Code != apperr.CodeModelInterestOverlap || ae.HTTPStatus != http.StatusConflict {
		t.Fatalf("expected 409 model_interest_overlap after retry, got %v", loserErr)
	}
	items, err := svc.ListMyModelRequestInterests(ctx, client)
	if err != nil || len(items) != 1 || items[0].RequestID != winner {
		t.Fatalf("expected only the winning interest, got %+v: %v", items, err)
	}
}
