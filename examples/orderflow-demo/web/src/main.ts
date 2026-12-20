import { renderCheckoutApp } from './checkout-ui';

const root = document.getElementById('app');
const apiBaseUrl =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ??
  'http://127.0.0.1:8085';

if (root) {
  renderCheckoutApp(root, { apiBaseUrl });
}
