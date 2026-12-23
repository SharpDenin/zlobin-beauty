package service

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/clients/internal/domain"
)

func TestRedactColorFormulaHidesTechnicalFields(t *testing.T) {
	id := uuid.New()
	f := domain.ColorFormula{
		ID: id, Name: "Majirel 7.1", Brand: "Loreal", Components: json.RawMessage(`[{"label":"7.1"}]`),
		Oxidizer: "6%", Ratio: "1:1.5", Comment: "secret", OmitFormula: true,
	}
	hidden := redactColorFormula(f, false)
	if !hidden.Redacted {
		t.Fatal("expected redacted")
	}
	if hidden.Name != "" || hidden.Brand != "" || hidden.Oxidizer != "" || hidden.Ratio != "" || hidden.Comment != "" {
		t.Fatalf("technical fields leaked: %+v", hidden)
	}
	if string(hidden.Components) != "[]" {
		t.Fatalf("components leaked: %s", hidden.Components)
	}
	if hidden.ID != id || !hidden.OmitFormula {
		t.Fatal("identity flags must remain")
	}
	shown := redactColorFormula(f, true)
	if shown.Redacted || shown.Name != "Majirel 7.1" {
		t.Fatal("owner/allowed viewer must see formula")
	}
}

func TestValidFormulaComponents(t *testing.T) {
	for _, raw := range []string{`[]`, `["8.1 15 г",{"label":"9.1","amount":"30 г"}]`,
		`[{"code":"8.1","grams":12.5},{"name":"8.1","brand":"EPICA","qty":"15,5","unit":"г"}]`,
		`[{"product_id":"a1000001-0001-4000-8000-000000000001","qty":4}]`} {
		if !validFormulaComponents(json.RawMessage(raw)) {
			t.Errorf("valid dose rejected: %s", raw)
		}
	}
	for _, raw := range []string{`{}`, `null`, `[" "]`, `[null]`, `[2]`, `[{}]`, `[{"label":7}]`,
		`[{"label":"8.1","qty":{}}]`, `[{"label":"8.1","brand":false}]`, `[{"product_id":"invalid"}]`} {
		if validFormulaComponents(json.RawMessage(raw)) {
			t.Errorf("invalid dose accepted: %s", raw)
		}
	}
}
