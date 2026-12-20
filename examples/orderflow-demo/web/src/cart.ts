export interface CartLine {
  sku: string;
  name: string;
  priceCents: number;
  quantity: number;
}

export function calculateCartSubtotalCents(lines: CartLine[]): number {
  return lines.reduce((sum, l) => sum + Math.max(0, l.priceCents) * Math.max(0, l.quantity), 0);
}

export function formatUsd(cents: number): string {
  const dollars = (cents / 100).toFixed(2);
  return `$${dollars}`;
}

export function validatePromoInput(code: string): string | null {
  const trimmed = code.trim();
  if (!trimmed) return null;
  if (!/^[A-Za-z0-9_-]{3,20}$/.test(trimmed)) {
    return 'Promo code must be 3-20 alphanumeric characters.';
  }
  return null;
}
