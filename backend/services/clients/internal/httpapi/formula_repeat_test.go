package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/shared/auth"
)

func putRepeat(t *testing.T, f directoryFixture, card, formula, actor uuid.UUID, body string, status int) {
	t.Helper()
	path := "/v1/clients/id/" + card.String() + "/formulas/" + formula.String() + "/repeat"
	r := httptest.NewRequest(http.MethodPut, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if actor != uuid.Nil {
		pair, err := auth.IssuePair(directoryJWT, actor, []string{"client"}, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Authorization", "Bearer "+pair.AccessToken)
	}
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("PUT repeat: want %d, got %d: %s", status, w.Code, w.Body)
	}
}

func TestFormulaRepeatRequiresExplicitChoice(t *testing.T) {
	f := newDirectoryFixture(t, nil, nil, http.StatusOK)
	card, formula := uuid.New(), uuid.New()
	putRepeat(t, f, card, formula, uuid.Nil, "{}", http.StatusUnauthorized)
	for _, invalid := range []string{"{}", `{"repeat_requested":null}`, `{"repeat_requested":"true"}`} {
		putRepeat(t, f, card, formula, f.client, invalid, http.StatusBadRequest)
	}
}

func TestFormulaRepeatOnlyClientAndLatestComposition(t *testing.T) {
	st := directoryTestStore(t)
	f := newDirectoryFixture(t, st, nil, http.StatusOK)
	card, err := f.svc.EnsureCardForMaster(t.Context(), f.org, f.client, f.master, "Клиент", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	formula := domain.ColorFormula{
		ID: uuid.New(), ClientCardID: card.ID, CreatedBy: f.master, CreatedAt: time.Now().UTC(),
		Name: "Технический состав", OmitFormula: true,
	}
	if err := st.CreateFormula(t.Context(), formula); err != nil {
		t.Fatal(err)
	}
	const yes = `{"repeat_requested":true}`
	for _, other := range []uuid.UUID{f.owner, f.master, uuid.New()} {
		putRepeat(t, f, card.ID, formula.ID, other, yes, http.StatusForbidden)
	}
	putRepeat(t, f, card.ID, formula.ID, f.client, yes, http.StatusOK)
	check := func(actor uuid.UUID, want bool, count int) {
		t.Helper()
		items, err := f.svc.ListFormulas(t.Context(), card.ID, actor)
		if err != nil || len(items) != count || items[0].RepeatRequested != want {
			t.Fatalf("unexpected repeat state: %+v, %v", items, err)
		}
		if actor == f.client && (!items[0].Redacted || items[0].Name != "") {
			t.Fatal("repeat preference leaked the private composition")
		}
		if count > 1 && items[1].RepeatRequested {
			t.Fatal("old preference still active")
		}
	}
	check(f.client, true, 1)
	check(f.master, true, 1)
	putRepeat(t, f, card.ID, formula.ID, f.client, `{"repeat_requested":false}`, http.StatusOK)
	check(f.master, false, 1)
	putRepeat(t, f, card.ID, formula.ID, f.client, yes, http.StatusOK)
	old := formula.ID
	formula.ID = uuid.New()
	formula.CreatedAt = formula.CreatedAt.Add(time.Minute)
	if err := st.CreateFormula(t.Context(), formula); err != nil {
		t.Fatal(err)
	}
	putRepeat(t, f, card.ID, old, f.client, yes, http.StatusBadRequest)
	check(f.master, false, 2)
}
