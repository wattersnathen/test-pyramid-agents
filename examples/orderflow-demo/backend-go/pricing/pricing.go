package pricing

import (
	"errors"
	"math"
	"strings"
)

var (
	ErrInvalidPromo    = errors.New("INVALID_PROMO")
	ErrNegativeAmount  = errors.New("INVALID_AMOUNT")
	ErrInvalidState    = errors.New("INVALID_STATE_TRANSITION")
)

type Breakdown struct {
	SubtotalCents int `json:"subtotalCents"`
	DiscountCents int `json:"discountCents"`
	TaxCents      int `json:"taxCents"`
	TotalCents    int `json:"totalCents"`
}

func Calculate(subtotalCents int, promoCode string, region string) (Breakdown, error) {
	if subtotalCents < 0 {
		return Breakdown{}, ErrNegativeAmount
	}

	discount := 0
	code := strings.ToUpper(strings.TrimSpace(promoCode))
	switch code {
	case "":
		discount = 0
	case "SAVE10":
		discount = int(math.Round(float64(subtotalCents) * 0.10))
	case "VIP20":
		discount = int(math.Round(float64(subtotalCents) * 0.20))
	case "FLAT500":
		discount = 500
	default:
		return Breakdown{}, ErrInvalidPromo
	}

	if discount > subtotalCents {
		discount = subtotalCents
	}

	taxable := subtotalCents - discount
	taxRate := regionTaxRate(region)
	tax := int(math.Round(float64(taxable) * taxRate))

	return Breakdown{
		SubtotalCents: subtotalCents,
		DiscountCents: discount,
		TaxCents:      tax,
		TotalCents:    taxable + tax,
	}, nil
}

func regionTaxRate(region string) float64 {
	switch strings.ToUpper(strings.TrimSpace(region)) {
	case "US-CA":
		return 0.0825
	case "US-NY":
		return 0.08875
	case "US-OR":
		return 0.0
	default:
		return 0.05
	}
}

func CanTransitionOrderStatus(from, to string) bool {
	switch from {
	case "created":
		return to == "paid" || to == "cancelled"
	case "paid":
		return to == "fulfilled" || to == "refunded"
	default:
		return false
	}
}
