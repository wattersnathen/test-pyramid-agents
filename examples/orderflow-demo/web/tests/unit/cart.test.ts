import { describe, expect, it } from 'vitest';
import { calculateCartSubtotalCents, formatUsd, validatePromoInput } from '../../src/cart';

describe('Cart pure unit logic (Layer 1)', () => {
  it('sums multiple cart line items in integer cents', () => {
    expect(
      calculateCartSubtotalCents([
        { sku: 'SKU-KB-01', name: 'Keyboard', priceCents: 10000, quantity: 2 },
        { sku: 'SKU-MS-02', name: 'Mouse', priceCents: 4000, quantity: 1 }
      ])
    ).toBe(24000);
  });

  it('formats cents to USD string', () => {
    expect(formatUsd(8660)).toBe('$86.60');
    expect(formatUsd(0)).toBe('$0.00');
  });

  it('accepts blank or valid alphanumeric promo codes', () => {
    expect(validatePromoInput('')).toBeNull();
    expect(validatePromoInput('VIP20')).toBeNull();
  });

  it('rejects malformed promo codes containing invalid symbols', () => {
    expect(validatePromoInput('$$$')).toMatch(/alphanumeric/i);
  });
});
