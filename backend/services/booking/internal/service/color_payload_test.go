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
	s.persistColorFormula(context.Background(), &domain.Appointment{ID: uuid.New(), MasterUserID: uuid.New(), ServiceName: "Окрашивание"}, &VisitSchemeInput{
		CategoryFields: json.RawMessage(`{"dye":"EPICA","shades":"8.1 15.5 г"}`),
		Components: []store.SchemeComponent{
			{Name: "8.1", Brand: "EPICA", Qty: "15.5", Unit: "г", Proportion: "1:1"},
			{Name: "8.1", Brand: "EPICA", Qty: "10", Unit: "г"},
		},
	})
	if len(got.Components) != 2 || got.Components[1]["qty"] != "10" {
		t.Fatalf("components: %+v", got.Components)
	}
	c := got.Components[0]
	if c["qty"] != "15.5" || c["unit"] != "г" || c["brand"] != "EPICA" || c["label"] != "8.1" || c["proportion"] != "1:1" {
		t.Errorf("unexpected component: %+v", c)
	}
}

func TestCareMaterialDoesNotReplaceColorFormula(t *testing.T) {
	client := &http.Client{Transport: colorPayloadTransport(func(r *http.Request) (*http.Response, error) {
		t.Fatal("care visit must not override the last color formula")
		return nil, nil
	})}
	s := &Service{clientsURL: "http://clients.test", internalToken: "test", httpClient: client}
	s.persistColorFormula(t.Context(), &domain.Appointment{ServiceName: "Уход"}, &VisitSchemeInput{
		CategoryFields: json.RawMessage(`{"product":"Бальзам","procedure":"Уход"}`),
		Components:     []store.SchemeComponent{{Name: "Бальзам", Qty: "10", Unit: "мл"}},
	})
}
