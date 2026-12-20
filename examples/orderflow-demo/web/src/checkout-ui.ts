import { formatUsd, validatePromoInput } from './cart';

export interface CheckoutUiOptions {
  apiBaseUrl: string;
  fetchImpl?: typeof fetch;
}

export function renderCheckoutApp(root: HTMLElement, options: CheckoutUiOptions): void {
  const fetchFn = options.fetchImpl ?? fetch;

  root.innerHTML = `
    <section data-testid="checkout-section">
      <h1>OrderFlow Checkout</h1>
      <p data-testid="selected-item">Mechanical Keyboard — $100.00</p>
      <form data-testid="checkout-form">
        <label>
          Quantity
          <input data-testid="qty-input" name="quantity" type="number" min="1" value="1" />
        </label>
        <label>
          Region
          <select data-testid="region-select" name="region">
            <option value="US-CA">California (US-CA)</option>
            <option value="US-OR">Oregon (US-OR)</option>
            <option value="US-NY">New York (US-NY)</option>
          </select>
        </label>
        <label>
          Promo Code
          <input data-testid="promo-input" name="promoCode" type="text" placeholder="VIP20" />
        </label>
        <button data-testid="submit-order-btn" type="submit">Place Order</button>
      </form>
      <div data-testid="checkout-error" role="alert"></div>
      <div data-testid="order-confirmation"></div>
    </section>
  `;

  const form = root.querySelector('[data-testid="checkout-form"]') as HTMLFormElement;
  const qtyInput = root.querySelector('[data-testid="qty-input"]') as HTMLInputElement;
  const regionSelect = root.querySelector('[data-testid="region-select"]') as HTMLSelectElement;
  const promoInput = root.querySelector('[data-testid="promo-input"]') as HTMLInputElement;
  const errBox = root.querySelector('[data-testid="checkout-error"]') as HTMLElement;
  const confBox = root.querySelector('[data-testid="order-confirmation"]') as HTMLElement;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.textContent = '';
    confBox.textContent = '';

    const promoErr = validatePromoInput(promoInput.value);
    if (promoErr) {
      errBox.textContent = promoErr;
      return;
    }

    const quantity = Number(qtyInput.value);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      errBox.textContent = 'Quantity must be at least 1.';
      return;
    }

    const res = await fetchFn(`${options.apiBaseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        region: regionSelect.value,
        promoCode: promoInput.value.trim(),
        items: [{ sku: 'SKU-KB-01', quantity }]
      })
    });

    const data = (await res.json()) as {
      orderId?: string;
      totalCents?: number;
      error?: string;
    };

    if (!res.ok) {
      errBox.textContent = data.error ?? 'Order failed';
      return;
    }

    confBox.textContent = `Order ${data.orderId} confirmed — Total ${formatUsd(data.totalCents ?? 0)}`;
  });
}
