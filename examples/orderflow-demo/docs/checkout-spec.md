# OrderFlow Checkout Specification

## Overview

OrderFlow provides a minimal polyglot e-commerce checkout flow with a Go HTTP backend (`backend-go`) and a TypeScript/Vite frontend (`web`).

## Pricing & Promo Discount Rules

Discounts are pure business logic tested at **Layer 1 (Unit)**:

- `SAVE10`: 10% off subtotal
- `VIP20`: 20% off subtotal
- `FLAT500`: $5.00 (500 cents) off subtotal, floored at 0 cents
- Unknown promo codes return an error (`INVALID_PROMO`).

Regional sales tax is applied **after** promo discounts:
- `US-CA`: 8.25% (rounded half-up to nearest cent)
- `US-NY`: 8.875%
- `US-OR`: 0%

## Order Creation API (`POST /api/orders`)

1. Validates non-empty cart items and positive quantities.
2. Rejects unknown promo codes with `400 Bad Request` (`code: INVALID_PROMO`).
3. Checks inventory availability; returns `409 Conflict` (`code: OUT_OF_STOCK`) when stock is insufficient.
4. Supports `idempotencyKey`: duplicate keys return the original `OrderResponse` without double-decrementing stock.
5. `POST /api/products` allows deterministic test data seeding before integration/contract/E2E runs.
