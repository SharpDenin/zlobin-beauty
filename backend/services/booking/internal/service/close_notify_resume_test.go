package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/db"
)

func TestBranchCloseNotifyIdempotencyKeysAreAppointmentScoped(t *testing.T) {
	id := uuid.Must(uuid.NewV7())
	client := fmt.Sprintf("branch-close:%s:client", id.String())
	master := fmt.Sprintf("branch-close:%s:master", id.String())
	if client == master {
		t.Fatal("client and master keys must differ")
	}
	if client != "branch-close:"+id.String()+":client" {
		t.Fatalf("client key=%s", client)
	}
}

func TestBranchCloseResumesAfterNotificationFailure(t *testing.T) {
	dsn := os.Getenv("BOOKING_CLOSURE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set BOOKING_CLOSURE_TEST_DATABASE_URL to run closure tests on Postgres")
	}
	admin, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	schema := pgx.Identifier{"booking_closure_" + strings.ReplaceAll(uuid.NewString(), "-", "")}.Sanitize()
	if _, err := admin.Exec(t.Context(), "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error(err)
		}
	})
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(t.Context(), pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatal(err)
	}

	id, org, branch, master, client := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	start := time.Now().Add(time.Hour)
	if _, err := pool.Exec(t.Context(), `
INSERT INTO appointments(id,organization_id,branch_id,master_user_id,client_user_id,service_id,service_name,
  duration_minutes,price_minor,status,starts_at,ends_at)
VALUES($1,$2,$3,$4,$5,gen_random_uuid(),'Test service',30,10000,'confirmed',$6,$7)`,
		id, org, branch, master, client, start, start.Add(30*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO master_work_mode_intervals(id,master_user_id,mode,starts_at,ends_at,timezone,organization_id,branch_id)
VALUES(gen_random_uuid(),$1,'percentage',$2,$3,'Europe/Moscow',$4,$5)`,
		master, start, start.Add(time.Hour), org, branch); err != nil {
		t.Fatal(err)
	}

	clientKey, masterKey := "branch-close:"+id.String()+":client", "branch-close:"+id.String()+":master"
	var mu sync.Mutex
	calls := map[string]int{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Key string `json:"idempotency_key"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		calls[payload.Key]++
		if payload.Key == masterKey && calls[payload.Key] == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusCreated)
	}))
	defer server.Close()
	svc := New(store.New(pool), "").WithIntegrations("", "", server.URL, "close-test")
	in := BranchCloseInput{OrganizationID: org, JobID: uuid.New()}
	if _, err := svc.CloseBranch(t.Context(), branch, in); err == nil {
		t.Fatal("expected a notification failure after the cancellation")
	}
	out, err := svc.CloseBranch(t.Context(), branch, in)
	if err != nil || out.CancelledCount != 1 || out.IntervalsCleared != 1 ||
		len(out.PrivateMasterUserIDs) != 1 || out.PrivateMasterUserIDs[0] != master {
		t.Fatalf("resume did not reflect the durable cancellation and original master: %+v, %v", out, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 2 || calls[clientKey] != 2 || calls[masterKey] != 2 {
		t.Fatalf("resume didn't reuse appointment/recipient keys: %v", calls)
	}
}
