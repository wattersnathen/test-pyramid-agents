package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func postJSON(t *testing.T, srv *Server, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	return rec
}

func TestOrdersHTTPIntegration(t *testing.T) {
	t.Run("creates order and decrements stock", func(t *testing.T) {
		srv := NewServer()
		rec := postJSON(t, srv, "/api/orders", CreateOrderRequest{
			Region:    "US-CA",
			PromoCode: "VIP20",
			Items:     []OrderItem{{SKU: "SKU-KB-01", Quantity: 1}},
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("expected 201, got %d (%s)", rec.Code, rec.Body.String())
		}
		var out OrderResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode failed: %v", err)
		}
		if out.TotalCents != 8660 {
			t.Fatalf("expected total 8660, got %d", out.TotalCents)
		}
		if srv.products["SKU-KB-01"].Stock != 9 {
			t.Fatalf("expected stock decremented to 9, got %d", srv.products["SKU-KB-01"].Stock)
		}
	})

	t.Run("honors idempotency key without double-decrementing inventory", func(t *testing.T) {
		srv := NewServer()
		req := CreateOrderRequest{
			IdempotencyKey: "idem-key-123",
			Region:         "US-OR",
			Items:          []OrderItem{{SKU: "SKU-MS-02", Quantity: 2}},
		}
		first := postJSON(t, srv, "/api/orders", req)
		second := postJSON(t, srv, "/api/orders", req)
		if first.Code != http.StatusCreated || second.Code != http.StatusCreated {
			t.Fatalf("expected 201 for both calls")
		}
		if srv.products["SKU-MS-02"].Stock != 13 {
			t.Fatalf("expected stock 13 (single decrement), got %d", srv.products["SKU-MS-02"].Stock)
		}
	})

	t.Run("returns 409 OUT_OF_STOCK when requested quantity exceeds inventory", func(t *testing.T) {
		srv := NewServer()
		rec := postJSON(t, srv, "/api/orders", CreateOrderRequest{
			Region: "US-CA",
			Items:  []OrderItem{{SKU: "SKU-KB-01", Quantity: 99}},
		})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409, got %d", rec.Code)
		}
	})
}
