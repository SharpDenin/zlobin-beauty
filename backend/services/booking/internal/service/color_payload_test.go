package service

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/store"
)

type colorPayloadTransport func(*http.Request) (*http.Response, error)

func (f colorPayloadTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestPersistFormulaRetainsQuantityUnitAndBrand(t *testing.T) {
	var got struct {
		Components []map[string]string `json:"components"`
	}
	client := &http.Client{Transport: colorPayloadTransport(func(r *http.Request) (*http.Response, error) {
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Errorf("decode payload: %v", err)
		}
		return &http.Response{StatusCode: http.StatusCreated, Body: io.NopCloser(strings.NewReader("{}"))}, nil
	})}
	s := &Service{clientsURL: "http://clients.test", internalToken: "test", httpClient: client}
	s.persistColorFormula(context.Background(), &domain.Appointment{ID: uuid.New(), MasterUserID: uuid.New()}, &VisitSchemeInput{
		Components: []store.SchemeComponent{{Name: "8.1", Brand: "EPICA", Qty: "15.5", Unit: "г", Proportion: "1:1"}},
	})
	if len(got.Components) != 1 {
		t.Fatalf("components: %+v", got.Components)
	}
	c := got.Components[0]
	if c["qty"] != "15.5" || c["unit"] != "г" || c["brand"] != "EPICA" || c["label"] != "8.1" || c["proportion"] != "1:1" {
		t.Errorf("unexpected component: %+v", c)
	}
}
