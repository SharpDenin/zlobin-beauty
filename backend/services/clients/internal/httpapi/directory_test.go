package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/service"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/auth"
	"github.com/zlobin/zlobin-beauty/backend/shared/db"
)

const directoryJWT = "test-client-directory-secret"
const directoryInternalToken = "test-client-directory-internal"

type directoryAppointment struct {
	ID             uuid.UUID `json:"id"`
	OrganizationID uuid.UUID `json:"organization_id"`
	BranchID       uuid.UUID `json:"branch_id"`
	ClientUserID   uuid.UUID `json:"client_user_id"`
}

type directoryFixture struct {
	org, foreignOrg, branch, otherBranch, closedBranch, foreignBranch uuid.UUID
	owner, admin, master, client, formerOwner                         uuid.UUID
	svc                                                               *service.Service
	handler                                                           *http.ServeMux
}

func newDirectoryFixture(t *testing.T, st *store.Store, bookings func(directoryFixture) []directoryAppointment, bookingStatus int) directoryFixture {
	t.Helper()
	f := directoryFixture{
		org: uuid.New(), foreignOrg: uuid.New(), branch: uuid.New(), otherBranch: uuid.New(),
		closedBranch: uuid.New(), foreignBranch: uuid.New(), owner: uuid.New(), admin: uuid.New(),
		master: uuid.New(), client: uuid.New(), formerOwner: uuid.New(),
	}
	appointments := []directoryAppointment{}
	if bookings != nil {
		appointments = bookings(f)
	}
	jsonReply := func(w http.ResponseWriter, body any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(body)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/internal/memberships/check", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.Header.Get("X-Internal-Token") != directoryInternalToken || !slices.Equal(q["role"], []string{"owner", "admin"}) {
			t.Error("directory membership must check the privileged organization roles using internal auth")
		}
		active := q.Get("organization_id") == f.org.String() &&
			(q.Get("user_id") == f.owner.String() || q.Get("user_id") == f.admin.String())
		jsonReply(w, map[string]bool{"active": active})
	})
	mux.HandleFunc("GET /v1/internal/organizations/{orgID}", func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, map[string]string{"id": r.PathValue("orgID"), "status": "active", "type": "salon"})
	})
	mux.HandleFunc("GET /v1/internal/organizations/{orgID}/contact-policy", func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, map[string]bool{"masters_see_client_contacts": false})
	})
	mux.HandleFunc("GET /v1/branches/{branchID}", func(w http.ResponseWriter, r *http.Request) {
		branch := r.PathValue("branchID")
		org := f.org
		if branch == f.foreignBranch.String() {
			org = f.foreignOrg
		}
		jsonReply(w, map[string]any{"id": branch, "organization_id": org, "active": branch != f.closedBranch.String()})
	})
	mux.HandleFunc("GET /v1/internal/appointments", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Internal-Token") != directoryInternalToken || r.URL.Query().Get("organization_id") != f.org.String() {
			t.Error("booking lookup must use the authorized organization and internal auth")
		}
		if bookingStatus != http.StatusOK {
			w.WriteHeader(bookingStatus)
			return
		}
		jsonReply(w, map[string]any{"items": appointments})
	})
	upstream := httptest.NewServer(mux)
	t.Cleanup(upstream.Close)
	f.svc = service.New(st, directoryInternalToken).WithOrganizations(upstream.URL).WithBooking(upstream.URL)
	f.handler = http.NewServeMux()
	New(f.svc, slog.New(slog.NewTextHandler(io.Discard, nil))).Routes(f.handler, directoryJWT)
	return f
}

func (f directoryFixture) get(t *testing.T, actor uuid.UUID, roles []string, path string) *httptest.ResponseRecorder {
	t.Helper()
	pair, err := auth.IssuePair(directoryJWT, actor, roles, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, path, nil)
	r.Header.Set("Authorization", "Bearer "+pair.AccessToken)
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	return w
}

func TestSalonDirectoryRequiresActiveMembershipAndBranch(t *testing.T) {
	f := newDirectoryFixture(t, nil, nil, http.StatusOK)
	p := "/v1/clients/directory?organization_id=" + f.org.String()
	for _, tt := range []struct {
		name  string
		actor uuid.UUID
		roles []string
		path  string
		want  int
	}{
		{"owner without master identity", f.owner, []string{"client"}, p + "&branch_id=" + f.branch.String(), http.StatusOK},
		{"admin membership", f.admin, []string{"client"}, p + "&branch_id=" + f.branch.String(), http.StatusOK},
		{"staff with legacy claim", f.master, []string{"master", "salon_admin"}, p, http.StatusForbidden},
		{"client", f.client, []string{"client"}, p, http.StatusForbidden},
		{"former owner", f.formerOwner, []string{"salon_owner"}, p, http.StatusForbidden},
		{"other organization", f.owner, []string{"salon_owner"}, "/v1/clients/directory?organization_id=" + f.foreignOrg.String(), http.StatusForbidden},
		{"other organization branch", f.owner, []string{"salon_owner"}, p + "&branch_id=" + f.foreignBranch.String(), http.StatusForbidden},
		{"closed branch", f.owner, []string{"salon_owner"}, p + "&branch_id=" + f.closedBranch.String(), http.StatusForbidden},
		{"empty branch is not organization scope", f.owner, []string{"salon_owner"}, p + "&branch_id=", http.StatusBadRequest},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := f.get(t, tt.actor, tt.roles, tt.path)
			if w.Code != tt.want {
				t.Fatalf("want %d, got %d: %s", tt.want, w.Code, w.Body)
			}
			if tt.want == http.StatusOK && strings.TrimSpace(w.Body.String()) != `{"items":[]}` {
				t.Fatalf("want an empty branch result, got %s", w.Body)
			}
		})
	}
	failed := newDirectoryFixture(t, nil, nil, http.StatusServiceUnavailable)
	w := failed.get(t, failed.owner, []string{"client"}, "/v1/clients/directory?organization_id="+failed.org.String()+"&branch_id="+failed.branch.String())
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("booking failure must not fall back to organization-wide directory: %d %s", w.Code, w.Body)
	}
}

func directoryTestStore(t *testing.T) *store.Store {
	t.Helper()
	dsn := os.Getenv("CLIENTS_DIRECTORY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set CLIENTS_DIRECTORY_TEST_DATABASE_URL to run directory tests on Postgres")
	}
	admin, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	schema := pgx.Identifier{"client_directory_" + strings.ReplaceAll(uuid.NewString(), "-", "")}.Sanitize()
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
	return store.New(pool)
}

func TestSalonDirectoryBranchRowsAndContactPrivacy(t *testing.T) {
	st := directoryTestStore(t)
	otherClient, pendingClient := uuid.New(), uuid.New()
	var appts []directoryAppointment
	f := newDirectoryFixture(t, st, func(f directoryFixture) []directoryAppointment {
		appts = []directoryAppointment{
			{uuid.New(), f.org, f.branch, f.client},
			{uuid.New(), f.org, f.otherBranch, f.client},
			{uuid.New(), f.org, f.otherBranch, otherClient},
			{uuid.New(), f.foreignOrg, f.branch, otherClient},
			{uuid.New(), f.org, f.branch, pendingClient},
		}
		return appts
	}, http.StatusOK)
	// Booking status/branch is kept in booking; CRM visits and cards are org-scoped.
	var cardID, foreignCardID uuid.UUID
	for i, appt := range appts[:4] {
		visitMaster := f.master
		if i >= 2 {
			visitMaster = uuid.New()
		}
		at := time.Now().UTC().Truncate(time.Microsecond).Add(time.Duration(i-10) * time.Hour)
		phone, email := "+79001000000", "private@example.test"
		card, err := f.svc.FromAppointment(t.Context(), service.FromAppointmentInput{
			AppointmentID: appt.ID, OrganizationID: appt.OrganizationID, MasterUserID: visitMaster,
			ClientUserID: appt.ClientUserID, DisplayName: "Клиент", Phone: &phone, Email: &email,
			ServiceName: "Стрижка", StartedAt: at.Add(-time.Hour), CompletedAt: at,
		})
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			cardID = card.ID
		}
		if i == 3 {
			foreignCardID = card.ID
		}
	}
	pending, err := f.svc.EnsureCardForMaster(t.Context(), f.org, pendingClient, f.master, "Ожидает визита", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	list := func(w *httptest.ResponseRecorder) []map[string]any {
		t.Helper()
		var response struct{ Items []map[string]any }
		if err := json.Unmarshal(w.Body.Bytes(), &response); w.Code != http.StatusOK || err != nil {
			t.Fatalf("invalid list response: %d %s (%v)", w.Code, w.Body, err)
		}
		return response.Items
	}
	p := "/v1/clients/directory?organization_id=" + f.org.String()
	items := list(f.get(t, f.owner, []string{"client"}, p+"&branch_id="+f.branch.String()))
	rows := make(map[any]map[string]any)
	for _, row := range items {
		rows[row["id"]] = row
	}
	card := rows[cardID.String()]
	if len(items) != 2 || card["visit_count"] != float64(1) || card["phone"] != "+79001000000" ||
		rows[pending.ID.String()]["visit_count"] != float64(0) {
		t.Fatalf("want only same-branch completed and confirmed CRM cards, got %v", items)
	}
	for _, key := range []string{"allergies", "general_notes", "birth_date", "preferences"} {
		if _, ok := card[key]; ok {
			t.Fatalf("directory must not include %q", key)
		}
	}
	items = list(f.get(t, f.admin, []string{"client"}, p))
	if len(items) != 3 {
		t.Fatalf("want three cards in the same organization, got %v", items)
	}
	items = list(f.get(t, f.master, []string{"master", "salon_admin"}, "/v1/clients/mine"))
	if len(items) != 1 || items[0]["contacts_hidden"] != true || items[0]["phone"] != nil || items[0]["email"] != nil {
		t.Fatalf("staff must only see their own related rows without hidden contacts, got %v", items)
	}
	foreign := f.get(t, f.owner, []string{"salon_owner"}, "/v1/clients/id/"+foreignCardID.String())
	if foreign.Code != http.StatusForbidden {
		t.Fatalf("foreign card must remain inaccessible: %d %s", foreign.Code, foreign.Body)
	}
}
