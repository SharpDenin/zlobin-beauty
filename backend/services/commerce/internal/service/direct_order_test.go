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

func TestConsumeReplayRequiresExactOperation(t *testing.T) {
	ref, other := uuid.New(), uuid.New()
	m := domain.StockMovement{
		ActorUserID: uuid.New(), LocationID: uuid.New(), ProductID: uuid.New(),
		Kind: domain.MovementConsumption, Qty: -1, Reason: "visit", RefType: "appointment", RefID: &ref,
	}
	if _, err := consumptionReplay(&m, m); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*domain.StockMovement){
		func(v *domain.StockMovement) { v.ActorUserID = other },
		func(v *domain.StockMovement) { v.LocationID = other },
		func(v *domain.StockMovement) { v.ProductID = other },
		func(v *domain.StockMovement) { v.Kind = domain.MovementAdjust },
		func(v *domain.StockMovement) { v.Qty = -2 },
		func(v *domain.StockMovement) { v.Reason = "other" },
		func(v *domain.StockMovement) { v.RefID = nil },
		func(v *domain.StockMovement) { v.RefID = &other },
		func(v *domain.StockMovement) { v.RefType = "service" },
	} {
		stored := m
		change(&stored)
		if out, err := consumptionReplay(&stored, m); err == nil || out != nil {
			t.Errorf("conflicting replay returned %+v", out)
		}
	}
}

func TestPaymentAtPickupOnlyCollectsRemainingAmount(t *testing.T) {
	for _, method := range []string{"cash", "cash_on_delivery", "bank_transfer"} {
		o := domain.ClientOrder{PaymentMethod: method, PaymentStatus: domain.PaymentStatusPartiallyPaid, AmountCollectedMinor: 300, TotalMinor: 500}
		for _, tc := range []struct {
			in     HandoverPickupInput
			amount int64
			status string
		}{
			{HandoverPickupInput{}, 300, domain.PaymentStatusPartiallyPaid},
			{HandoverPickupInput{PaymentReceived: true}, 500, domain.PaymentStatusPaid},
			{HandoverPickupInput{PaymentReceived: true, AmountCollectedMinor: 100}, 400, domain.PaymentStatusPartiallyPaid},
			{HandoverPickupInput{PaymentReceived: true, AmountCollectedMinor: 200}, 500, domain.PaymentStatusPaid},
		} {
			status, amount, err := pickupPayment(o, tc.in)
			if err != nil || status != tc.status || amount != tc.amount {
				t.Errorf("%s %+v: %s %d, %v", method, tc, status, amount, err)
			}
		}
		for _, bad := range []int64{-1, 201} {
			if _, _, err := pickupPayment(o, HandoverPickupInput{PaymentReceived: true, AmountCollectedMinor: bad}); err == nil {
				t.Errorf("invalid pickup amount accepted: %d", bad)
			}
		}
		o.PaymentStatus, o.AmountCollectedMinor = domain.PaymentStatusPaid, 500
		if status, amount, err := pickupPayment(o, HandoverPickupInput{PaymentReceived: true}); err != nil || amount != 500 || status != domain.PaymentStatusPaid {
			t.Errorf("prior payment changed: %d %s %v", amount, status, err)
		}
	}
}
