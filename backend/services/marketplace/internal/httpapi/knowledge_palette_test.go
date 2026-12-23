package httpapi

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/zlobin/zlobin-beauty/backend/services/marketplace/internal/domain"
)

func TestPaletteProjectsOnlyProductSheet(t *testing.T) {
	a := domain.KnowledgeArticle{Content: `{"type":"doc","content":[{"type":"productSheet","attrs":{"sku":"91022","shadeCode":"8.1","shadeName":"Пепельный","series":"COLORSHADE","source":"private"}},{"type":"paragraph","content":[{"text":"private"}]}]}`}
	raw, err := json.Marshal(paletteDTO(a))
	if err != nil || !strings.Contains(string(raw), `"shadeCode":"8.1"`) || strings.Contains(string(raw), "private") {
		t.Fatalf("unexpected palette: %s (%v)", raw, err)
	}
	for _, invalid := range []string{"{", `{"content":[{"type":"productSheet","attrs":{"sku":"1"}}]}`} {
		if paletteDTO(domain.KnowledgeArticle{Content: invalid}) != nil {
			t.Fatalf("invalid sheet %s", invalid)
		}
	}
}

func TestRepeatedKnowledgeFacetWithComma(t *testing.T) {
	r := httptest.NewRequest("GET", "/v1/knowledge?brand=A%2C+B&brand=Other&category=X%2C+Y", nil)
	q, err := parseKnowledgeListQuery(r)
	if err != nil || len(q.Brands) != 2 || q.Brands[0] != "A, B" || len(q.Categories) != 1 || q.Categories[0] != "X, Y" {
		t.Fatalf("lost literal facet %#v %v", q, err)
	}
}
