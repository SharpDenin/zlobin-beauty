package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/db"
)

func closeIntegrationDB(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("ORG_CLOSURE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set ORG_CLOSURE_TEST_DATABASE_URL to run closure tests on Postgres")
	}
	admin, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	schema := pgx.Identifier{"org_closure_" + strings.ReplaceAll(uuid.NewString(), "-", "")}.Sanitize()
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
	return New(store.New(pool)), pool
}

func seedCloseSalon(t *testing.T, pool *pgxpool.Pool, branchCount int) (owner, salon uuid.UUID, branches []uuid.UUID) {
	t.Helper()
	owner, salon = uuid.New(), uuid.New()
	closeExec(t, pool, `
INSERT INTO organizations(id, name, type, status, published, created_by)
VALUES ($1,'Close test salon','salon','active',TRUE,$2)`, salon, owner)
	closeExec(t, pool, `
INSERT INTO memberships(id,organization_id,user_id,role,status)
VALUES ($1,$2,$3,'owner','active')`, uuid.New(), salon, owner)
	for i := range branchCount {
		id := uuid.New()
		closeExec(t, pool, `
INSERT INTO branches(id,organization_id,name,city,address_line,published)
VALUES ($1,$2,$3,'Москва','Test Street',TRUE)`, id, salon, fmt.Sprintf("Branch %d", i))
		branches = append(branches, id)
	}
	return owner, salon, branches
}

func closeExec(t *testing.T, pool *pgxpool.Pool, query string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func requireCloseCode(t *testing.T, err error, code apperr.Code) {
	t.Helper()
	if ae, ok := apperr.As(err); !ok || ae.Code != code {
		t.Fatalf("want %s, got %v", code, err)
	}
}

func TestCloseOrganizationZeroBranchesAndMembershipRollback(t *testing.T) {
	svc, pool := closeIntegrationDB(t)
	_, salon, _ := seedCloseSalon(t, pool, 0)
	actor := uuid.New() // The caller need not be the creator.
	closeExec(t, pool, `
INSERT INTO memberships(id,organization_id,user_id,role,status)
VALUES ($1,$2,$3,'admin','active')`, uuid.New(), salon, actor)
	closeExec(t, pool, `
CREATE FUNCTION reject_membership_removal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'membership cleanup failed'; END;
$$;
CREATE TRIGGER reject_removed BEFORE UPDATE ON memberships
FOR EACH ROW WHEN (NEW.status = 'removed') EXECUTE FUNCTION reject_membership_removal();`)

	pre, err := svc.OrgClosePreflight(t.Context(), actor, salon)
	if err != nil || !pre.CanClose || len(pre.Branches) != 0 {
		t.Fatalf("zero-branch preflight = %+v, %v", pre, err)
	}
	_, err = svc.CloseOrganization(t.Context(), actor, salon)
	requireCloseCode(t, err, apperr.CodeInternal)
	org, err := svc.store.GetOrg(t.Context(), salon)
	if err != nil || org.Status != "active" || !org.Published {
		t.Fatalf("org was changed despite rollback: %+v, %v", org, err)
	}
	ok, err := svc.store.HasMembership(t.Context(), salon, actor, "admin")
	if err != nil || !ok {
		t.Fatalf("member lost access despite rollback: %v, %v", ok, err)
	}

	closeExec(t, pool, `DROP TRIGGER reject_removed ON memberships`)
	out, err := svc.CloseOrganization(t.Context(), actor, salon)
	if err != nil || out.Status != domain.OrganizationStatusClosed || out.Published || out.BranchesClosed != 0 {
		t.Fatalf("close result = %+v, %v", out, err)
	}
	members, err := svc.store.ListMembershipsByOrg(t.Context(), salon)
	if err != nil || len(members) != 2 || members[0].Status != "removed" || members[1].Status != "removed" {
		t.Fatalf("members not removed: %+v, %v", members, err)
	}
	replayed, err := svc.CloseOrganization(t.Context(), actor, salon)
	if err != nil || *replayed != *out {
		t.Fatalf("retry = %+v, %v; first result = %+v", replayed, err, out)
	}
	_, err = svc.CloseOrganization(t.Context(), uuid.New(), salon)
	requireCloseCode(t, err, apperr.CodeForbidden)
}

func TestCloseBranchCheckpointAndBlockersWithPublishedSibling(t *testing.T) {
	svc, pool := closeIntegrationDB(t)
	actor, salon, branches := seedCloseSalon(t, pool, 2)
	branchID, sibling := branches[0], branches[1]
	master := uuid.New()
	var bookingCalls, marketCalls atomic.Int32
	var blocker atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("X-Internal-Token") != "closure-test" {
			t.Errorf("missing internal token for %s", r.URL)
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "/close-stats"):
			if r.Method != http.MethodGet || r.URL.Query().Get("organization_id") != salon.String() {
				t.Errorf("invalid Booking preflight request: %s %s", r.Method, r.URL)
			}
			fmt.Fprint(w, `{"future_appointments":2,"masters_affected":1}`)
		case strings.HasSuffix(r.URL.Path, "/close-blockers"):
			if strings.Contains(r.URL.Path, branchID.String()) && blocker.Load() {
				fmt.Fprint(w, `{"blockers":[{"code":"open_deliveries","label":"Open deliveries","count":1}]}`)
			} else {
				fmt.Fprint(w, `{"blockers":[]}`)
			}
		case strings.HasSuffix(r.URL.Path, "/close"):
			var body map[string]json.RawMessage
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if _, booking := body["job_id"]; booking {
				bookingCalls.Add(1)
				fmt.Fprintf(w, `{"cancelled_count":2,"private_master_user_ids":[%q]}`, master.String())
				return
			}
			var ids []uuid.UUID
			if err := json.Unmarshal(body["private_master_user_ids"], &ids); err != nil || !reflect.DeepEqual(ids, []uuid.UUID{master}) {
				t.Errorf("Marketplace did not receive Booking checkpoint: %v, %v", ids, err)
			}
			if marketCalls.Add(1) == 1 {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			fmt.Fprint(w, `{}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	svc.WithAudit("", "closure-test").WithCloseIntegrations(server.URL, server.URL, server.URL)

	failed, err := svc.CloseBranch(t.Context(), actor, branchID)
	requireCloseCode(t, err, apperr.CodeInternal)
	if failed.Status != domain.BranchCloseFailed {
		t.Fatalf("job = %+v", failed)
	}
	blocker.Store(true)
	pre, err := svc.OrgClosePreflight(t.Context(), actor, salon)
	if err != nil || pre.CanClose || pre.ActiveBranches != 1 || len(pre.Branches) != 2 || len(pre.Blockers) != 1 {
		t.Fatalf("salon preflight dropped pending branch: %+v, %v", pre, err)
	}
	_, err = svc.CloseOrganization(t.Context(), actor, salon)
	requireCloseCode(t, err, apperr.CodeConflict)
	blocked, err := svc.CloseBranch(t.Context(), actor, branchID)
	requireCloseCode(t, err, apperr.CodeConflict)
	if blocked.ID != failed.ID || blocked.Status != domain.BranchCloseBlocked || bookingCalls.Load() != 1 || marketCalls.Load() != 1 {
		t.Fatalf("blocked retry ran downstream: %+v, calls %d and %d", blocked, bookingCalls.Load(), marketCalls.Load())
	}

	blocker.Store(false)
	done, err := svc.CloseBranch(t.Context(), actor, branchID)
	if err != nil || done.ID != failed.ID || done.Status != domain.BranchCloseCompleted || done.LastActiveBranch || done.OrgUnpublished {
		t.Fatalf("retry = %+v, %v", done, err)
	}
	published, err := svc.store.GetOrg(t.Context(), salon)
	if err != nil || !published.Published {
		t.Fatalf("retry unpublished salon with active sibling: %+v, %v", published, err)
	}
	b, err := svc.store.GetBranch(t.Context(), sibling)
	if err != nil || !b.Active || !b.Published {
		t.Fatalf("retry changed published sibling: %+v, %v", b, err)
	}
	replayed, err := svc.CloseBranch(t.Context(), actor, branchID)
	if err != nil || replayed.ID != done.ID || bookingCalls.Load() != 1 || marketCalls.Load() != 2 {
		t.Fatalf("completed job replay = %+v, %v; calls %d and %d", replayed, err, bookingCalls.Load(), marketCalls.Load())
	}
}

func TestCloseOrganizationWaitsForRunningAndResumesInactiveBranch(t *testing.T) {
	svc, pool := closeIntegrationDB(t)
	actor, salon, branches := seedCloseSalon(t, pool, 1)
	id, jobID := branches[0], uuid.New()
	closeExec(t, pool, `UPDATE branches SET active=FALSE,published=FALSE WHERE id=$1`, id)
	// A legacy blocked attempt can have a later clock than the service that
	// resumes the actual job. It must not hide a successful close.
	closeExec(t, pool, `
INSERT INTO branch_close_jobs(id,branch_id,organization_id,actor_user_id,status,updated_at)
VALUES ($1,$2,$3,$4,'running',NOW()-INTERVAL '1 second'),
       ($5,$2,$3,$4,'blocked',NOW()+INTERVAL '1 minute')`, jobID, id, salon, actor, uuid.New())

	pre, err := svc.OrgClosePreflight(t.Context(), actor, salon)
	if err != nil || pre.CanClose || len(pre.Blockers) != 1 || pre.Blockers[0].Code != "branch_close_in_progress" {
		t.Fatalf("org closure did not wait for live job: %+v, %v", pre, err)
	}
	running, err := svc.CloseBranch(t.Context(), actor, id)
	if err != nil || running.ID != jobID || running.Status != domain.BranchCloseRunning {
		t.Fatalf("concurrent branch close = %+v, %v", running, err)
	}
	_, err = svc.CloseOrganization(t.Context(), actor, salon)
	requireCloseCode(t, err, apperr.CodeConflict)
	_, err = svc.store.CloseOrganization(t.Context(), actor, domain.OrgCloseResult{OrganizationID: salon}, time.Now())
	if !errors.Is(err, store.ErrOrganizationBranchesPending) {
		t.Fatalf("finalization did not protect running branch: %v", err)
	}

	closeExec(t, pool, `UPDATE branch_close_jobs SET updated_at=now()-INTERVAL '2 minutes' WHERE id=$1`, jobID)
	pre, err = svc.OrgClosePreflight(t.Context(), actor, salon)
	if err != nil || !pre.CanClose || pre.ActiveBranches != 0 || len(pre.Branches) != 1 || pre.Branches[0].LatestJobStatus != "failed" {
		t.Fatalf("interrupted job cannot resume: %+v, %v", pre, err)
	}
	done, err := svc.CloseOrganization(t.Context(), actor, salon)
	if err != nil || done.Status != domain.OrganizationStatusClosed || done.BranchesClosed != 1 {
		t.Fatalf("salon retry = %+v, %v", done, err)
	}
	job, err := svc.store.GetBranchCloseJob(t.Context(), jobID)
	if err != nil || job.Status != domain.BranchCloseCompleted || !job.LastActiveBranch || !job.OrgUnpublished {
		t.Fatalf("interrupted job wasn't completed: %+v, %v", job, err)
	}
	latest, err := svc.store.LatestBranchCloseJob(t.Context(), id)
	if err != nil || latest == nil || latest.ID != jobID || latest.Status != domain.BranchCloseCompleted {
		t.Fatalf("completed job hidden by a stale attempt: %+v, %v", latest, err)
	}
	replayed, err := svc.CloseOrganization(t.Context(), actor, salon)
	if err != nil || *replayed != *done {
		t.Fatalf("retry = %+v, %v; first result = %+v", replayed, err, done)
	}
}
