package httpapi

import (
	"encoding/json"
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
		Brand: "EPICA", Components: json.RawMessage(`[{"label":"8.1","qty":"15","unit":"г"}]`),
		Oxidizer: "6%", Ratio: "1:1", Comment: "secret",
	}
	if err := st.CreateFormula(t.Context(), formula); err != nil {
		t.Fatal(err)
	}
	const yes = `{"repeat_requested":true}`
	for _, other := range []uuid.UUID{f.owner, f.master, uuid.New()} {
		putRepeat(t, f, card.ID, formula.ID, other, yes, http.StatusForbidden)
	}
	putRepeat(t, f, card.ID, formula.ID, f.client, yes, http.StatusOK)
	for _, prefix := range []string{"/v1/clients/id/", "/v1/client-cards/id/"} {
		path := prefix + card.ID.String() + "/formulas"
		w := f.get(t, f.client, []string{"client", "master"}, path)
		var result struct {
			Items []map[string]any `json:"items"`
		}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Items) != 1 {
			t.Fatalf("GET %s: %d %s", path, w.Code, w.Body)
		}
		row := result.Items[0]
		if row["redacted"] != true || row["repeat_requested"] != true || row["id"] != formula.ID.String() {
			t.Fatalf("missing private repeat option: %v", row)
		}
		for _, field := range []string{"name", "brand", "components", "oxidizer", "ratio", "comment"} {
			if _, leaked := row[field]; leaked {
				t.Fatalf("private formula field %q present in %s", field, path)
			}
		}
		token, err := auth.IssuePair(directoryJWT, f.client, []string{"client", "master"}, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"name":"Новый состав","components":["8.1"]}`))
		r.Header.Set("Authorization", "Bearer "+token.AccessToken)
		w = httptest.NewRecorder()
		f.handler.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatalf("client replaced the master's formula via %s: %d %s", path, w.Code, w.Body)
		}
	}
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
