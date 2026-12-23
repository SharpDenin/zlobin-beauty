package service

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/commerce/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/commerce/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/auth"
	"github.com/zlobin/zlobin-beauty/backend/shared/httpx"
)

func TestPersonalInventoryScope(t *testing.T) {
	master, other := uuid.New(), uuid.New()
	ctx := context.WithValue(context.Background(), httpx.KeyClaims, &auth.Claims{UserID: master, Roles: []string{"master"}})
	if !personalInventoryScope(ctx, master, master) || personalInventoryScope(ctx, other, other) ||
		personalInventoryScope(ctx, master, other) || personalInventoryScope(context.Background(), master, master) {
		t.Fatal("personal scope must be restricted to the authenticated master")
	}
	client := context.WithValue(context.Background(), httpx.KeyClaims, &auth.Claims{UserID: master, Roles: []string{"client"}})
	if personalInventoryScope(client, master, master) {
		t.Fatal("client gained inventory access")
	}
	svc := &Service{}
	if err := svc.requireLocationWrite(ctx, master, &domain.StockLocation{Kind: domain.LocationMaster, OrganizationID: master, OwnerUserID: &other}); err == nil {
		t.Fatal("unexpected access to another master's location")
	}
}

func TestOrderBuyerLocationAccess(t *testing.T) {
	org, actor, other := uuid.New(), uuid.New(), uuid.New()
	roles := map[uuid.UUID]string{actor: "admin", other: "staff"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		active := q.Get("organization_id") == org.String() && slices.Contains(q["role"], roles[uuid.MustParse(q.Get("user_id"))])
		fmt.Fprintf(w, `{"active":%t}`, active)
	}))
	defer server.Close()
	svc := New(nil).WithIntegrations(server.URL, "internal")
	ctx := context.Background()
	shared := &domain.StockLocation{Kind: domain.LocationSalon, OrganizationID: org}
	private := &domain.StockLocation{Kind: domain.LocationMaster, OrganizationID: org, OwnerUserID: &other}
	if err := svc.requireOrderBuyer(ctx, actor, org, shared); err != nil {
		t.Fatal("administrator must be allowed to receive a shared order", err)
	}
	if svc.requireOrderBuyer(ctx, actor, org, private) == nil || svc.requireOrderBuyer(ctx, other, org, shared) == nil {
		t.Fatal("administrator accessed private stock or staff ordered for shared stock")
	}
	private.OwnerUserID = &actor
	if err := svc.requireOrderBuyer(ctx, actor, org, private); err != nil {
		t.Fatal("authorized buyer cannot access own order", err)
	}
	if svc.requireOrderBuyer(ctx, actor, uuid.New(), private) == nil {
		t.Fatal("wrong buyer organization")
	}
	solo := context.WithValue(ctx, httpx.KeyClaims, &auth.Claims{UserID: actor, Roles: []string{"master"}})
	shared.OrganizationID, private.OrganizationID = actor, actor
	if svc.requireOrderBuyer(solo, actor, actor, shared) == nil || svc.requireOrderBuyer(solo, actor, actor, private) != nil {
		t.Fatal("solo master must have access exclusively to their own stock")
	}
}

func TestOrderCoalescesRepeatedProductForReceipt(t *testing.T) {
	supplier, product := uuid.New(), uuid.New()
	built, err := buildOrderItems(supplier, []OrderItemInput{
		{ProductID: product, QtyOrdered: 1.5}, {ProductID: product, QtyOrdered: 2},
	}, func(id uuid.UUID) (*domain.Product, error) {
		return &domain.Product{ID: id, OrganizationID: supplier, Published: true, ForSale: true, PriceMinor: 100}, nil
	})
	if err != nil || len(built.Items) != 1 || built.Items[0].QtyOrdered != 3.5 || built.SubtotalMinor != 350 {
		t.Fatalf("repeated product cannot be received as one line: %+v, %v", built, err)
	}
}

func TestIncomingBeforeFirstReceipt(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	balances := []domain.StockBalanceView{{StockBalance: domain.StockBalance{ProductID: a, QtyOnHand: 4, QtyReserved: 2}}}
	missing := applyIncoming(balances, []store.IncomingLine{{ProductID: a, Qty: 1.5}, {ProductID: b, Qty: 3}})
	if balances[0].QtyIncoming != 1.5 || balances[0].QtyOnHand != 4 || balances[0].QtyReserved != 2 || len(missing) != 1 || missing[b] != 3 {
		t.Fatalf("incorrect incoming allocation: %v, %v", balances, missing)
	}
	row := emptyStockView(uuid.New(), domain.Product{ID: b, Name: "Color", Unit: "pcs"})
	if row.ProductID != b || row.Unit != "pcs" || row.QtyOnHand != 0 {
		t.Fatal("unreceived product became available")
	}
}

func TestRepDeliveryPayment(t *testing.T) {
	for _, tc := range []struct {
		paid  bool
		cents int64
		valid bool
	}{
		{true, 0, false}, {true, -1, false}, {true, 999, true}, {true, 1000, true}, {true, 1001, false}, {false, 0, true}, {false, 10, false},
	} {
		err := validateDeliveryPayment(CompleteDeliveryInput{PaymentReceived: tc.paid, AmountCollectedMinor: tc.cents}, 1000)
		if (err == nil) != tc.valid {
			t.Errorf("payment %+v: %v", tc, err)
		}
	}
}
