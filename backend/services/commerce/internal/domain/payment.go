package domain

import "strings"

// ValidPaymentMethod reports whether m is an allowed supplier-order payment method.
func ValidPaymentMethod(m string) bool {
	switch strings.TrimSpace(m) {
	case PaymentMethodCash, PaymentMethodBankTransfer, PaymentMethodCard, PaymentMethodInvoice:
		return true
	default:
		return false
	}
}

// ValidClientPickupPaymentMethod reports whether m is allowed for new client-shop
// checkout (pay on pickup only). Source of truth for client shop; card/invoice
// and other online methods are rejected for new orders. Legacy orders may still
// store historical methods and are handled outside of create-path validation.
func ValidClientPickupPaymentMethod(m string) bool {
	switch strings.TrimSpace(m) {
	case PaymentMethodCash, PaymentMethodBankTransfer:
		return true
	default:
		return false
	}
}

// InitialPaymentStatus chooses pending for cash, awaiting_payment otherwise.
func InitialPaymentStatus(method string) string {
	if strings.TrimSpace(method) == PaymentMethodCash {
		return PaymentStatusPending
	}
	return PaymentStatusAwaitingPayment
}

// NormalizePaymentMethod returns a trimmed method or cash when empty.
func NormalizePaymentMethod(m string) string {
	m = strings.TrimSpace(m)
	if m == "" {
		return PaymentMethodCash
	}
	return m
}

// ClientOrderReturnCreditMinor returns the debt_ledger amount for a full return.
// Ledger convention (existing writers): delivery_charge is positive (increases
// client debt), payment is negative (reduces debt). return_credit follows the
// same credit direction as payment: negative amount_minor equal to the
// delivered merchandise value.
func ClientOrderReturnCreditMinor(items []ClientOrderItem) int64 {
	// Legacy orders lack delivery quantities on every line. A zero next
	// to a delivered line means that product was left with the supplier.
	hasDelivery := false
	for _, it := range items {
		if it.QtyDelivered > 0 {
			hasDelivery = true
			break
		}
	}
	var total int64
	for _, it := range items {
		qty := it.QtyDelivered
		if !hasDelivery {
			qty = it.Qty
		}
		total += LineTotalMinor(qty, it.PriceMinor)
	}
	if total == 0 {
		return 0
	}
	return -total
}

// CollectedPaymentStatus leaves online authorizations intact until pickup.
func CollectedPaymentStatus(previous string, total, collected int64) string {
	if collected == 0 {
		return previous
	}
	if collected == total {
		return PaymentStatusPaid
	}
	return PaymentStatusPartiallyPaid
}
