package store

import (
	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/commerce/internal/domain"
	"testing"
)

func TestRepDeliveryRechecksLockedRow(t *testing.T) {
	actor, other := uuid.New(), uuid.New()
	params := MarkDeliveredParams{RequireAssignment: true, ActorUserID: actor}
	order := domain.ClientOrder{Status: domain.ClientOrderStatusInDelivery, RepUserID: &actor}
	if err := validateLockedDelivery(order, params); err != nil {
		t.Fatal(err)
	}
	order.RepUserID = &other
	if validateLockedDelivery(order, params) == nil {
		t.Fatal("reassigned delivery accepted")
	}
	params.RequireAssignment = false
	if validateLockedDelivery(order, params) != nil {
		t.Fatal("administrator blocked")
	}
	order.Status = domain.ClientOrderStatusDelivered
	if validateLockedDelivery(order, params) == nil {
		t.Fatal("repeat confirmation would double charge")
	}
}

func TestRepDeliveryValidatesEveryLine(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	items := []domain.ClientOrderItem{{ProductID: a, Qty: 2, PriceMinor: 100}, {ProductID: b, Qty: 1, PriceMinor: 150}}
	_, total, err := deliveredQuantities(items, []DeliveredItemQty{{ProductID: a, QtyDelivered: 1.5}, {ProductID: b, QtyDelivered: 1}})
	if err != nil || total != 300 {
		t.Fatalf("delivered total %d: %v", total, err)
	}
	for _, bad := range [][]DeliveredItemQty{
		{{ProductID: a, QtyDelivered: 1}},
		{{ProductID: a, QtyDelivered: 1}, {ProductID: a, QtyDelivered: 1}},
		{{ProductID: a, QtyDelivered: 1}, {ProductID: uuid.New(), QtyDelivered: 1}},
		{{ProductID: a, QtyDelivered: 3}, {ProductID: b, QtyDelivered: 1}},
		{{ProductID: a, QtyDelivered: -1}, {ProductID: b, QtyDelivered: 1}},
	} {
		if _, _, err := deliveredQuantities(items, bad); err == nil {
			t.Errorf("invalid lines accepted: %v", bad)
		}
	}
}
