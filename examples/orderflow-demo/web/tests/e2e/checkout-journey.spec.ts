import { expect, test } from '@playwright/test';

// Thin Layer 4 (E2E) critical journey: verifies cross-system browser -> Vite UI -> Go API checkout flow.
// Pure promo/tax math and validation permutations are intentionally pushed down to Layers 1-3.
test('VIP California buyer completes checkout journey with VIP20 promo', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('qty-input').fill('1');
  await page.getByTestId('region-select').selectOption('US-CA');
  await page.getByTestId('promo-input').fill('VIP20');
  await page.getByTestId('submit-order-btn').click();

  await expect(page.getByTestId('order-confirmation')).toContainText('Total $86.60');
});
