package store

import (
	"github.com/google/uuid"
	"strings"
	"testing"
)

func TestKnowledgeWhereCombinesSheetAndRelationalFilters(t *testing.T) {
	sku := "epica professional\x1f91022"
	id := uuid.New()
	where, args, next := knowledgeWhere(KnowledgeListFilter{
		PublishedOnly: true, PaletteOnly: true, Brands: []string{"50%_"},
		ProductIDs: []uuid.UUID{id}, ProductKeys: []string{sku},
		ProductCategoryIDs: []uuid.UUID{uuid.New()}, CategoryProductKeys: []string{sku}, CategoryProductIDs: []uuid.UUID{id},
	})
	for _, bit := range []string{"published = TRUE", "shadeCode", "knowledge_article_categories", "knowledge_article_products", "ka.product_id IS NULL", "substring(ka.content"} {
		if !strings.Contains(where, bit) {
			t.Fatalf("missing %s: %s", bit, where)
		}
	}
	if next != len(args)+1 || len(args) != 6 || strings.Contains(where, "%!") || args[0].([]string)[0] != `50\%\_` {
		t.Fatalf("bad query parameters: %s %#v", where, args)
	}
}

// A search for "50%" or "a_b" must look for that text, not act as a LIKE wildcard.
func TestKnowledgeWhereEscapesLikeWildcards(t *testing.T) {
	cases := map[string]string{
		"50%":     `%50\%%`,
		"a_b":     `%a\_b%`,
		`c:\dir`:  `%c:\\dir%`,
		"  Otium": `%Otium%`,
	}
	for q, wantLike := range cases {
		where, args, _ := knowledgeWhere(KnowledgeListFilter{Query: q})
		if !strings.Contains(where, "ka.title ILIKE") {
			t.Fatalf("%q: query filter missing: %s", q, where)
		}
		var found bool
		for _, a := range args {
			if s, ok := a.(string); ok && s == wantLike {
				found = true
			}
		}
		if !found {
			t.Fatalf("%q: want ILIKE argument %q in %#v", q, wantLike, args)
		}
	}
}

func TestKnowledgeWhereSkipsBlankQuery(t *testing.T) {
	where, args, _ := knowledgeWhere(KnowledgeListFilter{Query: "   "})
	if strings.Contains(where, "ILIKE") || len(args) != 0 {
		t.Fatalf("blank query must not add a filter: %s %#v", where, args)
	}
}
