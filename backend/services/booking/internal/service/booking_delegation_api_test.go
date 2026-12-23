package service_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/httpapi"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/service"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/auth"
	"github.com/zlobin/zlobin-beauty/backend/shared/db"
)

type bookingDelegationFixture struct {
	api                                            *http.ServeMux
	start                                          time.Time
	salon, foreignOrg, branch, foreignBranch       uuid.UUID
	inactiveBranch                                 uuid.UUID
	owner, admin, master, client, platformAdmin    uuid.UUID
	profile, foreign, spoofed, unbound, branchless uuid.UUID
	inactive, removed                              uuid.UUID
	serviceID, crossOrgService, foreignOccurrence  uuid.UUID
	adminRemoved                                   atomic.Bool
	cardCalls, capacityCalls                       atomic.Int32
	notifications                                  chan bookingTestNotification
}

type bookingTestNotification struct {
	UserID uuid.UUID `json:"user_id"`
	Type   string    `json:"type"`
	Title  string    `json:"title"`
}

const bookingDelegationJWT = "booking-delegation-test-jwt"

func newBookingDelegationFixture(t *testing.T, st *store.Store) *bookingDelegationFixture {
	t.Helper()
	f := &bookingDelegationFixture{
		api:   http.NewServeMux(),
		start: time.Now().UTC().Truncate(24 * time.Hour).Add(34 * time.Hour),
		salon: uuid.New(), foreignOrg: uuid.New(), branch: uuid.New(), foreignBranch: uuid.New(),
		inactiveBranch: uuid.New(),
		owner:          uuid.New(), admin: uuid.New(), master: uuid.New(), client: uuid.New(), platformAdmin: uuid.New(),
		profile: uuid.New(), foreign: uuid.New(), spoofed: uuid.New(), unbound: uuid.New(), branchless: uuid.New(),
		inactive: uuid.New(), removed: uuid.New(),
		serviceID: uuid.New(), crossOrgService: uuid.New(), foreignOccurrence: uuid.New(),
		notifications: make(chan bookingTestNotification, 30),
	}
	jsonReply := func(w http.ResponseWriter, body any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(body)
	}
	branches := map[string]uuid.UUID{
		f.branch.String(): f.salon, f.inactiveBranch.String(): f.salon, f.foreignBranch.String(): f.foreignOrg,
	}
	profiles := map[string]struct{ org, branch, user uuid.UUID }{
		f.profile.String():    {f.salon, f.branch, f.master},
		f.master.String():     {f.salon, f.branch, f.master},
		f.foreign.String():    {f.foreignOrg, f.foreignBranch, f.master},
		f.spoofed.String():    {f.salon, f.foreignBranch, f.master},
		f.unbound.String():    {uuid.Nil, f.branch, f.master},
		f.branchless.String(): {f.salon, uuid.Nil, f.master},
		f.inactive.String():   {f.salon, f.inactiveBranch, f.master},
		f.removed.String():    {f.salon, f.branch, uuid.New()},
	}
	const internalToken = "booking-delegation-test-internal"
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/masters/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		p, ok := profiles[id]
		if !ok {
			http.NotFound(w, r)
			return
		}
		if id == f.master.String() {
			id = f.profile.String()
		}
		serviceOrg := p.org
		if serviceOrg == uuid.Nil {
			serviceOrg = f.salon
		}
		jsonReply(w, map[string]any{
			"master": map[string]any{"id": id, "user_id": p.user, "organization_id": p.org, "branch_id": p.branch, "published": true},
			"services": []map[string]any{
				{"id": f.serviceID, "organization_id": serviceOrg, "name": "Haircut", "duration_minutes": 60},
				{"id": f.crossOrgService, "organization_id": f.foreignOrg, "name": "Other service", "duration_minutes": 60},
			},
		})
	})
	mux.HandleFunc("GET /v1/internal/memberships/check", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		role := ""
		if q.Get("organization_id") == f.salon.String() {
			switch q.Get("user_id") {
			case f.owner.String():
				role = "owner"
			case f.admin.String():
				if !f.adminRemoved.Load() {
					role = "admin"
				}
			case f.master.String():
				role = "master"
			}
		} else if q.Get("organization_id") == f.foreignOrg.String() && q.Get("user_id") == f.master.String() {
			role = "master"
		}
		jsonReply(w, map[string]any{"active": role != "" && slices.Contains(q["role"], role)})
	})
	mux.HandleFunc("GET /v1/internal/organizations/{orgID}", func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, map[string]any{"id": r.PathValue("orgID"), "type": "salon", "status": "active"})
	})
	mux.HandleFunc("GET /v1/internal/organizations/{orgID}/members", func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, map[string]any{"items": []map[string]any{{"user_id": f.master, "role": "master", "status": "active"}}})
	})
	mux.HandleFunc("GET /v1/branches/{branchID}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("branchID")
		org, ok := branches[id]
		if !ok {
			http.NotFound(w, r)
			return
		}
		jsonReply(w, map[string]any{"id": id, "organization_id": org, "active": id != f.inactiveBranch.String(), "timezone": "UTC"})
	})
	mux.HandleFunc("GET /v1/internal/branches/{branchID}/publication", func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, map[string]any{"branch_active": r.PathValue("branchID") != f.inactiveBranch.String()})
	})
	mux.HandleFunc("GET /v1/occurrences/{id}", func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, map[string]any{
			"id": f.foreignOccurrence, "master_user_id": f.master, "service_id": f.serviceID,
			"branch_id": f.foreignBranch, "status": "scheduled", "starts_at": f.start, "ends_at": f.start.Add(time.Hour),
		})
	})
	mux.HandleFunc("POST /v1/internal/occurrences/{id}/book", func(w http.ResponseWriter, _ *http.Request) {
		f.capacityCalls.Add(1)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /v1/internal/client-cards/ensure", func(w http.ResponseWriter, _ *http.Request) {
		f.cardCalls.Add(1)
		jsonReply(w, map[string]any{"id": uuid.New()})
	})
	mux.HandleFunc("POST /v1/internal/notifications", func(w http.ResponseWriter, r *http.Request) {
		var event bookingTestNotification
		if err := json.NewDecoder(r.Body).Decode(&event); err != nil {
			t.Errorf("decode notification: %v", err)
		}
		f.notifications <- event
		w.WriteHeader(http.StatusNoContent)
	})
	deps := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/internal/") &&
			r.Header.Get("X-Internal-Token") != internalToken {
			http.Error(w, "missing internal token", http.StatusUnauthorized)
			return
		}
		mux.ServeHTTP(w, r)
	}))
	t.Cleanup(deps.Close)
	svc := service.New(st, deps.URL).WithIntegrations(deps.URL, deps.URL, deps.URL, internalToken)
	httpapi.New(svc, nil, internalToken).Routes(f.api, bookingDelegationJWT)
	return f
}

func (f *bookingDelegationFixture) post(t *testing.T, actor uuid.UUID, path string, body any, key string, want int) *httptest.ResponseRecorder {
	t.Helper()
	return f.request(t, actor, http.MethodPost, "/v1/appointments"+path, body, key, want)
}

func (f *bookingDelegationFixture) request(t *testing.T, actor uuid.UUID, method, path string, body any, key string, want int) *httptest.ResponseRecorder {
	t.Helper()
	roles := []string{"client"}
	switch actor {
	case f.admin:
		roles = append(roles, "salon_admin")
	case f.master:
		roles = append(roles, "master")
	case f.platformAdmin:
		roles = append(roles, "system_admin")
	}
	token, _, err := auth.IssueAccessToken(bookingDelegationJWT, actor, uuid.New(), roles, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	var raw []byte
	if body != nil {
		raw, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	res := httptest.NewRecorder()
	f.api.ServeHTTP(res, req)
	if res.Code != want {
		t.Fatalf("%s: got HTTP %d, want %d: %s", path, res.Code, want, res.Body)
	}
	return res
}

func (f *bookingDelegationFixture) createBody(profile, serviceID uuid.UUID, at time.Time) map[string]any {
	return map[string]any{"master_id": profile, "service_id": serviceID, "client_user_id": f.client, "starts_at": at}
}

func TestPlannerTitlesProtectSalonHistory(t *testing.T) {
	f := newBookingDelegationFixture(t, nil)
	for _, tc := range []struct {
		name  string
		actor uuid.UUID
		org   string
		want  int
	}{
		{"anonymous", uuid.Nil, f.salon.String(), http.StatusUnauthorized},
		{"invalid organization", f.owner, "invalid", http.StatusBadRequest},
		{"zero organization", f.owner, uuid.Nil.String(), http.StatusBadRequest},
		{"client", f.client, f.salon.String(), http.StatusForbidden},
		{"staff", f.master, f.salon.String(), http.StatusForbidden},
		{"other organization", f.owner, f.foreignOrg.String(), http.StatusForbidden},
		{"another master", f.owner, "&service_master_id=" + f.master.String(), http.StatusForbidden},
		{"invalid master", f.master, "&service_master_id=invalid", http.StatusBadRequest},
		{"another salon's history", f.admin, f.foreignOrg.String() + "&service_master_id=" + f.master.String(), http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/v1/planner/titles?organization_id="+tc.org, nil)
			if tc.actor != uuid.Nil {
				token, _, err := auth.IssueAccessToken(bookingDelegationJWT, tc.actor, uuid.New(), []string{"client"}, time.Now())
				if err != nil {
					t.Fatal(err)
				}
				req.Header.Set("Authorization", "Bearer "+token)
			}
			res := httptest.NewRecorder()
			f.api.ServeHTTP(res, req)
			if res.Code != tc.want {
				t.Fatalf("got HTTP %d, want %d: %s", res.Code, tc.want, res.Body)
			}
		})
	}
}

func TestDelegatedCreateRejectsUnmanagedTargets(t *testing.T) {
	// All these requests must fail before touching the booking store.
	f := newBookingDelegationFixture(t, nil)
	for _, actor := range []struct {
		id   uuid.UUID
		role string
	}{{f.owner, "owner"}, {f.admin, "admin"}} {
		for _, tc := range []struct {
			name               string
			profile, serviceID uuid.UUID
		}{
			{"foreign salon", f.foreign, f.serviceID},
			{"foreign branch", f.spoofed, f.serviceID},
			{"unassigned profile", f.unbound, f.serviceID},
			{"branchless profile", f.branchless, f.serviceID},
			{"inactive branch", f.inactive, f.serviceID},
			{"foreign service", f.profile, f.crossOrgService},
			{"removed master membership", f.removed, f.serviceID},
		} {
			t.Run(actor.role+"/"+tc.name, func(t *testing.T) {
				f.post(t, actor.id, "", f.createBody(tc.profile, tc.serviceID, f.start), "", http.StatusForbidden)
			})
		}
	}
	f.post(t, f.platformAdmin, "", f.createBody(f.profile, f.serviceID, f.start), "", http.StatusForbidden)
	for _, field := range []string{"branch_id", "organization_id"} {
		body := f.createBody(f.profile, f.serviceID, f.start)
		body[field] = uuid.New()
		f.post(t, f.owner, "", body, "", http.StatusBadRequest)
	}
}

type bookingTestAppointment struct {
	ID       uuid.UUID `json:"id"`
	OrgID    uuid.UUID `json:"organization_id"`
	BranchID uuid.UUID `json:"branch_id"`
	MasterID uuid.UUID `json:"master_user_id"`
	ClientID uuid.UUID `json:"client_user_id"`
	Status   string    `json:"status"`
}

func decodeBookingTestAppointment(t *testing.T, res *httptest.ResponseRecorder) bookingTestAppointment {
	t.Helper()
	var a bookingTestAppointment
	if err := json.Unmarshal(res.Body.Bytes(), &a); err != nil || a.ID == uuid.Nil {
		t.Fatalf("invalid appointment response: %s (%v)", res.Body, err)
	}
	return a
}

func bookingFixturePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("BOOKING_DATABASE_URL")
	if dsn == "" {
		dsn = os.Getenv("DATABASE_URL")
	}
	if dsn == "" {
		t.Skip("BOOKING_DATABASE_URL / DATABASE_URL not set")
	}
	ctx := t.Context()
	pool, err := db.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatal(err)
	}
	return pool
}

func TestCalendarRejectsInvalidScopeAndStatus(t *testing.T) {
	f := newBookingDelegationFixture(t, nil)
	block := map[string]any{
		"organization_id": f.foreignOrg, "title": "Appointment", "category": "personal",
		"starts_at": f.start, "ends_at": f.start.Add(time.Hour), "timezone": "UTC",
	}
	f.request(t, f.owner, http.MethodPost, "/v1/planner/blocks", block, "", http.StatusForbidden)
	f.request(t, f.master, http.MethodGet, "/v1/appointments/mine?role=master&status=other", nil, "", http.StatusBadRequest)
	path := "/v1/calendar/appointments?organization_id=" + f.salon.String() + "&from=2027-01-01T00:00:00Z&to=2027-01-02T00:00:00Z&status=other"
	f.request(t, f.owner, http.MethodGet, path, nil, "", http.StatusBadRequest)
}

func TestCalendarIsolationAndQueueAPI(t *testing.T) {
	ctx := t.Context()
	pool := bookingFixturePool(t)
	st := store.New(pool)
	f := newBookingDelegationFixture(t, st)
	t.Cleanup(func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := pool.Exec(cleanup, "DELETE FROM planner_blocks WHERE owner_user_id=$1", f.master); err != nil {
			t.Error(err)
		}
		if _, err := pool.Exec(cleanup, "DELETE FROM appointments WHERE master_user_id=$1", f.master); err != nil {
			t.Error(err)
		}
	})
	for i, orgID := range []*uuid.UUID{nil, &f.salon, &f.foreignOrg} {
		start := f.start.Add(time.Duration(i+200) * time.Hour)
		if err := st.InsertPlannerBlock(ctx, store.PlannerBlock{
			ID: uuid.New(), OwnerUserID: f.master, OrganizationID: orgID,
			Title: []string{"personal", "salon", "foreign"}[i], StartsAt: start, EndsAt: start.Add(time.Hour),
			Timezone: "UTC", CreatedAt: time.Now(), UpdatedAt: time.Now(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	dates := "&from=" + f.start.Format(time.RFC3339) + "&to=" + f.start.Add(300*time.Hour).Format(time.RFC3339)
	salon := "organization_id=" + f.salon.String() + dates
	reply := f.request(t, f.owner, http.MethodGet, "/v1/planner/blocks?"+salon, nil, "", http.StatusOK)
	var blocks struct{ Items []struct{ Title string } }
	if err := json.Unmarshal(reply.Body.Bytes(), &blocks); err != nil || len(blocks.Items) != 2 || blocks.Items[0].Title != "personal" || blocks.Items[1].Title != "salon" {
		t.Fatalf("unexpected staff blocks: %s (%v)", reply.Body, err)
	}
	// All later appointments sort ahead of the only pending request in the normal feed.
	if _, err := pool.Exec(ctx, `
INSERT INTO appointments(id, organization_id, branch_id, master_user_id, client_user_id, service_id, service_name,
  duration_minutes, price_minor, status, starts_at, ends_at)
SELECT gen_random_uuid(), $1, $2, $3, $4, $5, 'Queue test', 30, 10000,
  CASE WHEN n = 0 THEN 'pending_confirmation' ELSE 'confirmed' END,
  $6::timestamptz + n * interval '1 hour', $6::timestamptz + n * interval '1 hour' + interval '30 minutes'
FROM generate_series(0, 101) AS n`, f.salon, f.branch, f.master, f.client, f.serviceID, f.start); err != nil {
		t.Fatal(err)
	}
	mine := "/v1/appointments/mine?role=master&status=pending_confirmation"
	managed := "/v1/calendar/appointments?" + salon + "&branch_id=" + f.branch.String() + "&status=pending_confirmation"
	check := func(actor uuid.UUID, path string, count int) uuid.UUID {
		t.Helper()
		res := f.request(t, actor, http.MethodGet, path, nil, "", http.StatusOK)
		var appointments struct{ Items []bookingTestAppointment }
		if err := json.Unmarshal(res.Body.Bytes(), &appointments); err != nil || len(appointments.Items) != count {
			t.Fatalf("%s: expected %d appointments, got %d (%v)", path, count, len(appointments.Items), err)
		}
		if count == 0 {
			return uuid.Nil
		}
		item := appointments.Items[0]
		if item.Status != domain.StatusPendingConfirmation || item.MasterID != f.master || item.BranchID != f.branch {
			t.Fatalf("incorrect queue item: %+v", item)
		}
		return item.ID
	}
	id := check(f.master, mine, 1)
	check(f.master, mine+dates, 1)
	check(f.owner, managed, 1)
	if err := st.HideAppointmentForUser(ctx, id, f.master, time.Now()); err != nil {
		t.Fatal(err)
	}
	check(f.master, mine, 0)
	check(f.master, mine+"&hidden=1", 1)
	check(f.owner, managed, 1)
}

func TestDelegatedCreateAndConfirmAPI(t *testing.T) {
	ctx := t.Context()
	pool := bookingFixturePool(t)
	st := store.New(pool)
	f := newBookingDelegationFixture(t, st)
	t.Cleanup(func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = pool.Exec(cleanup, "DELETE FROM appointments WHERE master_user_id=$1", f.master)
		_, _ = pool.Exec(cleanup, "DELETE FROM working_hours WHERE master_user_id=$1", f.master)
		_, _ = pool.Exec(cleanup, "DELETE FROM master_work_mode_intervals WHERE master_user_id=$1", f.master)
		_, _ = pool.Exec(cleanup, "DELETE FROM idempotency_keys WHERE user_id = ANY($1::uuid[])", []uuid.UUID{f.owner, f.admin, f.master, f.client})
	})
	if err := st.ReplaceWorkingHours(ctx, f.master, []domain.WorkingHours{{
		ID: uuid.New(), MasterUserID: f.master, Weekday: int(f.start.Weekday()), StartMinute: 540, EndMinute: 1260,
	}}); err != nil {
		t.Fatal(err)
	}
	key := uuid.NewString()
	for i, actor := range []uuid.UUID{f.owner, f.admin} {
		body := f.createBody(f.profile, f.serviceID, f.start.Add(time.Duration(i)*time.Hour))
		a := decodeBookingTestAppointment(t, f.post(t, actor, "", body, key, http.StatusCreated))
		if a.OrgID != f.salon || a.BranchID != f.branch || a.MasterID != f.master || a.ClientID != f.client || a.Status != domain.StatusPendingConfirmation {
			t.Fatalf("wrong delegated appointment: %+v", a)
		}
		for _, want := range []bookingTestNotification{
			{f.master, "appointment.created", "Новая запись от салона"},
			{f.client, "appointment.created", "Салон создал запись"},
		} {
			select {
			case got := <-f.notifications:
				if got != want {
					t.Fatalf("delegated creation notification = %+v, want %+v", got, want)
				}
			default:
				t.Fatal("missing delegated creation notification")
			}
		}
		if again := decodeBookingTestAppointment(t, f.post(t, actor, "", body, key, http.StatusCreated)); again.ID != a.ID {
			t.Fatalf("same actor/key created another appointment: %+v", again)
		}
		if actor == f.admin {
			f.adminRemoved.Store(true)
			f.post(t, actor, "", body, key, http.StatusForbidden)
			f.adminRemoved.Store(false)
		}
		conflict := f.post(t, actor, "", body, "", http.StatusConflict)
		if !bytes.Contains(conflict.Body.Bytes(), []byte(apperr.CodeAppointmentTimeConflict)) {
			t.Fatalf("delegation must preserve slot conflict: %s", conflict.Body)
		}
		path := "/" + a.ID.String()
		f.post(t, actor, path+"/view-client-card", nil, "", http.StatusForbidden)
		f.post(t, f.client, path+"/confirm", nil, "", http.StatusForbidden)
		f.post(t, f.platformAdmin, path+"/confirm", nil, "", http.StatusForbidden)
		confirmed := decodeBookingTestAppointment(t, f.post(t, actor, path+"/confirm", nil, "", http.StatusOK))
		if confirmed.Status != domain.StatusConfirmed {
			t.Fatalf("confirm status = %s", confirmed.Status)
		}
		history, err := st.ListHistory(ctx, a.ID)
		if err != nil || len(history) != 1 || history[0].ActorUserID != actor {
			t.Fatalf("history must record the real delegate: %+v, %v", history, err)
		}
		for _, recipient := range []uuid.UUID{f.client, f.master} {
			select {
			case event := <-f.notifications:
				if event.UserID != recipient || event.Type != "appointment.confirmed" {
					t.Fatalf("wrong confirmation notification: %+v", event)
				}
			default:
				t.Fatal("missing confirmation notification")
			}
		}
	}
	if f.cardCalls.Load() != 0 {
		t.Fatal("delegation must not access the clients service to grant or impersonate card review")
	}
	f.post(t, f.platformAdmin, "", f.createBody(f.profile, f.serviceID, f.start), key, http.StatusForbidden)
	for _, actor := range []uuid.UUID{f.owner, f.admin} {
		body := f.createBody(f.profile, f.serviceID, f.start.Add(2*time.Hour))
		body["occurrence_id"] = f.foreignOccurrence
		f.post(t, actor, "", body, "", http.StatusForbidden)
		delete(body, "occurrence_id")
		body["source"], body["complete_now"] = "manual_entry", true
		f.post(t, actor, "", body, "", http.StatusForbidden)
	}
	if f.capacityCalls.Load() != 0 {
		t.Fatal("a foreign occurrence must not reserve capacity")
	}
	a := decodeBookingTestAppointment(t, f.post(t, f.master, "", f.createBody(f.profile, f.serviceID, f.start.Add(2*time.Hour)), "", http.StatusCreated))
	path := "/" + a.ID.String()
	res := f.post(t, f.master, path+"/confirm", nil, "", http.StatusConflict)
	if !bytes.Contains(res.Body.Bytes(), []byte(apperr.CodeClientCardViewRequired)) {
		t.Fatalf("assigned master lost card view guard: %s", res.Body)
	}
	f.post(t, f.master, path+"/view-client-card", nil, "", http.StatusOK)
	f.post(t, f.master, path+"/confirm", nil, "", http.StatusOK)
	if f.cardCalls.Load() != 1 {
		t.Fatal("expected exactly one card review by the assigned master")
	}
	clientBooking := f.createBody(f.profile, f.serviceID, f.start.Add(3*time.Hour))
	delete(clientBooking, "client_user_id")
	a = decodeBookingTestAppointment(t, f.post(t, f.client, "", clientBooking, "", http.StatusCreated))
	if rejected := decodeBookingTestAppointment(t, f.post(t, f.master, "/"+a.ID.String()+"/reject", map[string]string{"reason": "unavailable"}, "", http.StatusOK)); rejected.Status != domain.StatusCancelledByMaster {
		t.Fatalf("assigned master rejection changed: %+v", rejected)
	}
	for i, branch := range []uuid.UUID{f.foreignBranch, uuid.Nil, f.inactiveBranch, f.branch} {
		a := domain.Appointment{
			ID: uuid.New(), OrganizationID: f.salon, BranchID: branch, MasterUserID: f.master, ClientUserID: f.client,
			ServiceID: f.crossOrgService, ServiceName: "Legacy booking", DurationMinutes: 60, Currency: "RUB",
			Status: domain.StatusPendingConfirmation, StartsAt: f.start.Add(time.Duration(4+i) * time.Hour),
			EndsAt: f.start.Add(time.Duration(5+i) * time.Hour), CreatedAt: time.Now(), UpdatedAt: time.Now(),
		}
		if err := st.CreateAppointment(ctx, a); err != nil {
			t.Fatal(err)
		}
		path := "/" + a.ID.String()
		for _, actor := range []uuid.UUID{f.owner, f.admin} {
			if branch != f.branch {
				f.post(t, actor, path+"/confirm", nil, "", http.StatusForbidden)
			}
			f.post(t, actor, path+"/copy", map[string]any{"starts_at": f.start.Add(8 * time.Hour)}, "", http.StatusForbidden)
		}
		if branch == f.branch {
			rejected := decodeBookingTestAppointment(t, f.post(t, f.admin, path+"/reject", map[string]string{"reason": "salon declined"}, "", http.StatusOK))
			if rejected.Status != domain.StatusCancelledBySalon {
				t.Fatalf("existing salon rejection changed: %+v", rejected)
			}
		}
	}
	shift := f.start.Add(8 * time.Hour)
	if err := st.CreateWorkModeInterval(ctx, domain.WorkModeInterval{
		ID: uuid.New(), MasterUserID: f.master, Mode: domain.WorkModePercentage,
		StartsAt: shift, EndsAt: shift.Add(time.Hour), Timezone: "UTC",
		OrganizationID: &f.foreignOrg, BranchID: &f.foreignBranch, CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}, nil); err != nil {
		t.Fatal(err)
	}
	body := f.createBody(f.profile, f.serviceID, shift)
	for _, actor := range []uuid.UUID{f.owner, f.admin} {
		f.post(t, actor, "", body, "", http.StatusForbidden)
	}
	a = decodeBookingTestAppointment(t, f.post(t, f.master, "", body, "", http.StatusCreated))
	for _, actor := range []uuid.UUID{f.owner, f.admin} {
		f.post(t, actor, "/"+a.ID.String()+"/confirm", nil, "", http.StatusForbidden)
	}
}
