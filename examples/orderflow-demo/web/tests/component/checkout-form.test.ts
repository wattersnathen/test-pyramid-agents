// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { renderCheckoutApp } from '../../src/checkout-ui';

describe('CheckoutForm component in isolation (Layer 2)', () => {
  it('validates malformed promo input client-side without calling backend', () => {
    const root = document.createElement('div');
    const fetchMock = vi.fn();
    renderCheckoutApp(root, {
      apiBaseUrl: 'http://mock.local',
      fetchImpl: fetchMock as unknown as typeof fetch
    });

    const promo = root.querySelector('[data-testid="promo-input"]') as HTMLInputElement;
    promo.value = '!!bad!!';
    const form = root.querySelector('[data-testid="checkout-form"]') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="checkout-error"]')?.textContent).toMatch(/alphanumeric/i);
  });

  it('renders order confirmation when backend returns 201', async () => {
    const root = document.createElement('div');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ orderId: 'ORD-0001', totalCents: 8660 })
    });
    renderCheckoutApp(root, {
      apiBaseUrl: 'http://mock.local',
      fetchImpl: fetchMock as unknown as typeof fetch
    });

    const promo = root.querySelector('[data-testid="promo-input"]') as HTMLInputElement;
    promo.value = 'VIP20';
    const form = root.querySelector('[data-testid="checkout-form"]') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));

    await vi.waitFor(() => {
      expect(root.querySelector('[data-testid="order-confirmation"]')?.textContent).toContain(
        'Order ORD-0001 confirmed — Total $86.60'
      );
    });
  });
});
