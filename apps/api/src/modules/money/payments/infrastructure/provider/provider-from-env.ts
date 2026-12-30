// Builds the process's payment port from the env settings (money spec §5.2; `paymentSettingsOf`).
import type { PaymentSettings } from '@goparcel/contracts';
import { FakePaymentAdapter } from './fake-adapter.js';
import type { PaymentProvider } from './port.js';
import { UnconfiguredPaymentProvider } from './unconfigured-adapter.js';

export function paymentProviderFromSettings(settings: PaymentSettings): PaymentProvider {
  switch (settings.adapter) {
    case 'none':
      return new UnconfiguredPaymentProvider();
    case 'fake':
      return new FakePaymentAdapter({
        baseUrl: settings.baseUrl,
        apiKeyId: settings.apiKeyId,
        apiKeySecret: settings.apiKeySecret,
        ...(settings.webhookSecret === undefined ? {} : { webhookSecret: settings.webhookSecret }),
      });
  }
}
