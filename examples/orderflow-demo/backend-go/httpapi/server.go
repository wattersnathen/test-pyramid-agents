package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"

	"orderflow/pricing"
)

type Product struct {
	SKU        string `json:"sku"`
	Name       string `json:"name"`
	PriceCents int    `json:"priceCents"`
	Stock      int    `json:"stock"`
}

type OrderItem struct {
	SKU      string `json:"sku"`
	Quantity int    `json:"quantity"`
}

type CreateOrderRequest struct {
	IdempotencyKey string      `json:"idempotencyKey"`
	Region         string      `json:"region"`
	PromoCode      string      `json:"promoCode"`
	Items          []OrderItem `json:"items"`
}

type OrderResponse struct {
	OrderID       string `json:"orderId"`
	Status        string `json:"status"`
	SubtotalCents int    `json:"subtotalCents"`
	DiscountCents int    `json:"discountCents"`
	TaxCents      int    `json:"taxCents"`
	TotalCents    int    `json:"totalCents"`
}

type ErrorResponse struct {
	Error string `json:"error"`
	Code  string `json:"code"`
}

type Server struct {
	mu          sync.Mutex
	products    map[string]Product
	orders      map[string]OrderResponse
	orderSeq    int
	mux         *http.ServeMux
}

func NewServer() *Server {
	s := &Server{
		products: map[string]Product{
			"SKU-KB-01": {SKU: "SKU-KB-01", Name: "Mechanical Keyboard", PriceCents: 10000, Stock: 10},
			"SKU-MS-02": {SKU: "SKU-MS-02", Name: "Wireless Mouse", PriceCents: 4000, Stock: 15},
		},
		orders: make(map[string]OrderResponse),
		mux:    http.NewServeMux(),
	}
	s.mux.HandleFunc("/api/health", s.handleHealth)
	s.mux.HandleFunc("/api/products", s.handleProducts)
	s.mux.HandleFunc("/api/orders", s.handleOrders)
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	s.mux.ServeHTTP(w, r)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleProducts(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if r.Method == http.MethodGet {
		list := make([]Product, 0, len(s.products))
		for _, p := range s.products {
			list = append(list, p)
		}
		writeJSON(w, http.StatusOK, map[string]any{"products": list})
		return
	}

	if r.Method == http.MethodPost {
		var p Product
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil || p.SKU == "" || p.PriceCents < 0 || p.Stock < 0 {
			writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: "Invalid product payload", Code: "INVALID_PRODUCT"})
			return
		}
		s.products[p.SKU] = p
		writeJSON(w, http.StatusCreated, p)
		return
	}

	w.WriteHeader(http.StatusMethodNotAllowed)
}

func (s *Server) handleOrders(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	var req CreateOrderRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Items) == 0 {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: "Order must include at least one item", Code: "EMPTY_CART"})
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if req.IdempotencyKey != "" {
		if prev, exists := s.orders[req.IdempotencyKey]; exists {
			writeJSON(w, http.StatusCreated, prev)
			return
		}
	}

	subtotal := 0
	for _, item := range req.Items {
		if item.Quantity <= 0 {
			writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: "Quantity must be positive", Code: "INVALID_QUANTITY"})
			return
		}
		prod, ok := s.products[item.SKU]
		if !ok {
			writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: "Unknown SKU: " + item.SKU, Code: "UNKNOWN_SKU"})
			return
		}
		if prod.Stock < item.Quantity {
			writeJSON(w, http.StatusConflict, ErrorResponse{Error: "Insufficient stock for " + item.SKU, Code: "OUT_OF_STOCK"})
			return
		}
		subtotal += prod.PriceCents * item.Quantity
	}

	bd, err := pricing.Calculate(subtotal, req.PromoCode, req.Region)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: "Unknown promo code", Code: err.Error()})
		return
	}

	for _, item := range req.Items {
		prod := s.products[item.SKU]
		prod.Stock -= item.Quantity
		s.products[item.SKU] = prod
	}

	s.orderSeq++
	resp := OrderResponse{
		OrderID:       fmt.Sprintf("ORD-%04d", s.orderSeq),
		Status:        "created",
		SubtotalCents: bd.SubtotalCents,
		DiscountCents: bd.DiscountCents,
		TaxCents:      bd.TaxCents,
		TotalCents:    bd.TotalCents,
	}
	if req.IdempotencyKey != "" {
		s.orders[req.IdempotencyKey] = resp
	}
	writeJSON(w, http.StatusCreated, resp)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
