package pricing

import (
	"errors"
	"testing"
)

func TestCalculateDiscountsAndTax(t *testing.T) {
	t.Run("applies VIP20 before California sales tax", func(t *testing.T) {
		got, err := Calculate(10000, "VIP20", "US-CA")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.DiscountCents != 2000 || got.TaxCents != 660 || got.TotalCents != 8660 {
			t.Fatalf("unexpected breakdown: %+v", got)
		}
	})

	t.Run("applies FLAT500 in tax-free Oregon", func(t *testing.T) {
		got, err := Calculate(2500, "FLAT500", "US-OR")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.DiscountCents != 500 || got.TaxCents != 0 || got.TotalCents != 2000 {
			t.Fatalf("unexpected breakdown: %+v", got)
		}
	})

	t.Run("floors discount at subtotal for small carts", func(t *testing.T) {
		got, err := Calculate(300, "FLAT500", "US-CA")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.DiscountCents != 300 || got.TotalCents != 0 {
			t.Fatalf("expected floored total 0, got %+v", got)
		}
	})

	t.Run("rejects unknown promo code", func(t *testing.T) {
		_, err := Calculate(5000, "EXPIRED99", "US-CA")
		if !errors.Is(err, ErrInvalidPromo) {
			t.Fatalf("expected ErrInvalidPromo, got %v", err)
		}
	})

	t.Run("rejects negative subtotal", func(t *testing.T) {
		_, err := Calculate(-100, "", "US-CA")
		if !errors.Is(err, ErrNegativeAmount) {
			t.Fatalf("expected ErrNegativeAmount, got %v", err)
		}
	})
}

func TestOrderStateTransitions(t *testing.T) {
	if !CanTransitionOrderStatus("created", "paid") {
		t.Fatal("expected created -> paid to be allowed")
	}
	if CanTransitionOrderStatus("cancelled", "paid") {
		t.Fatal("expected cancelled -> paid to be rejected")
	}
}
