package service

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/marketplace/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/marketplace/internal/store"
)

type knowledgeTransport func(*http.Request) (*http.Response, error)

func (fn knowledgeTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func TestRecommendationOptionalNormsDoNotElevateAccess(t *testing.T) {
	var calls int
	client := &http.Client{Transport: knowledgeTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("Authorization") != "Bearer viewer" || r.Header.Get("X-Internal-Token") != "" {
			t.Error("must use viewer credentials")
		}
		return &http.Response{StatusCode: http.StatusForbidden, Body: io.NopCloser(strings.NewReader("no permission"))}, nil
	})}
	s := &Service{commerceURL: "https://commerce.test", bookingURL: "https://booking.test", httpClient: client}
	in := KnowledgeRecommendInput{AccessToken: "viewer", ViewerID: uuid.New(), OrganizationID: uuid.New(), ServiceID: uuid.New()}
	result, err := s.RecommendKnowledge(context.Background(), in)
	if err != nil || len(result.Items) != 0 || result.EmptyReason != EmptyReasonService {
		t.Fatalf("private norms should yield an empty result: %+v %v", result, err)
	}
	in.AppointmentID = uuid.New()
	if _, err := s.RecommendKnowledge(context.Background(), in); err == nil || calls != 2 {
		t.Fatal("an inaccessible appointment must still be rejected before requesting norms")
	}
}

func TestKnowledgeProductFiltersSeparateBrandsAndCategories(t *testing.T) {
	selected, other, category := uuid.New(), uuid.New(), uuid.New()
	client := &http.Client{Transport: knowledgeTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method != "POST" || r.URL.Path != "/v1/internal/products/knowledge" || r.Header.Get("X-Internal-Token") != "svc" {
			t.Error("expected internal catalog projection")
		}
		body := `{"items":[{"id":"` + selected.String() + `","brand":"Epica Professional","sku":"91022"},` +
			`{"id":"` + other.String() + `","brand":"Other","sku":"91022","category_id":"` + category.String() + `"}]}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	s := &Service{commerceURL: "https://commerce.test", httpClient: client, internalToken: "svc"}
	f := store.KnowledgeListFilter{ProductIDs: []uuid.UUID{selected}, ProductCategoryIDs: []uuid.UUID{category}}
	if err := s.expandProductFilters(context.Background(), &f); err != nil {
		t.Fatal(err)
	}
	if len(f.ProductKeys) != 1 || f.ProductKeys[0] != "epica professional\x1f91022" ||
		len(f.CategoryProductKeys) != 1 || f.CategoryProductKeys[0] != "other\x1f91022" ||
		len(f.CategoryProductIDs) != 1 || f.CategoryProductIDs[0] != other {
		t.Fatalf("crossed brand or category filters: %+v", f)
	}
}

func TestUniqueUUIDs(t *testing.T) {
	a := uuid.MustParse("11111111-1111-1111-1111-111111111111")
	b := uuid.MustParse("22222222-2222-2222-2222-222222222222")
	got := UniqueUUIDs([]uuid.UUID{a, uuid.Nil, a, b})
	if len(got) != 2 || got[0] != a || got[1] != b {
		t.Fatalf("got %v", got)
	}
}

func TestEmptyRecommendationReason(t *testing.T) {
	if EmptyRecommendationReason(true, false, false) != EmptyReasonProduct {
		t.Fatal("product empty")
	}
	if EmptyRecommendationReason(false, true, false) != EmptyReasonService {
		t.Fatal("service empty")
	}
	if EmptyRecommendationReason(false, false, true) != EmptyReasonGeneric {
		t.Fatal("generic empty")
	}
}

func TestRecommendationContext(t *testing.T) {
	pid := uuid.MustParse("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
	sidProd := uuid.MustParse("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
	article := domain.KnowledgeArticle{Title: "Majirel протокол", Category: "Колористика", Brand: "L'Oreal", ProductIDs: []uuid.UUID{pid}}
	if RecommendationContext(article, []uuid.UUID{pid}, nil, "") != RecommendationContextProduct {
		t.Fatal("product context")
	}
	serviceOnly := domain.KnowledgeArticle{Title: "Уход", ProductIDs: []uuid.UUID{sidProd}}
	if RecommendationContext(serviceOnly, nil, []uuid.UUID{sidProd}, "") != RecommendationContextService {
		t.Fatal("service context")
	}
	search := domain.KnowledgeArticle{Title: "Балаяж на Koleston", Category: "Колористика"}
	if RecommendationContext(search, nil, nil, "балаяж") != RecommendationContextSearch {
		t.Fatal("search context")
	}
	if RecommendationContext(domain.KnowledgeArticle{Title: "Other"}, nil, nil, "") != RecommendationContextRelated {
		t.Fatal("related fallback")
	}
}

func TestRecommendationDoesNotInventChemistry(t *testing.T) {
	missing := uuid.MustParse("cccccccc-cccc-cccc-cccc-cccccccccccc")
	article := domain.KnowledgeArticle{Title: "Olaplex уход", ProductIDs: []uuid.UUID{uuid.MustParse("dddddddd-dddd-dddd-dddd-dddddddddddd")}}
	if RecommendationContext(article, []uuid.UUID{missing}, nil, "") == RecommendationContextProduct {
		t.Fatal("unrelated article must not be claimed as product alternative")
	}
}

func TestEmptyReasonDoesNotClaimStoredAlternative(t *testing.T) {
	msg := EmptyRecommendationReason(true, false, false)
	if strings.Contains(strings.ToLower(msg), "замен") && !strings.Contains(msg, "нет сохранённой") {
		t.Fatalf("must not invent a substitute: %s", msg)
	}
	if msg != EmptyReasonProduct {
		t.Fatalf("got %s", msg)
	}
}
