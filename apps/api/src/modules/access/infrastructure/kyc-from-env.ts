import { type ApiEnv, kycAdapterOf } from '@goparcel/contracts';
import type { Clock } from '../../../platform/clock/index.js';
import type { KycProvider } from '../application/kyc-provider.js';
import { StubKycAdapter } from './stub-kyc-adapter.js';

/**
 * The KYC adapter KYC_ADAPTER names (access spec §8.1); env.ts has already checked it. Throws when APP_STAGE =
 * pilot: the stub refuses to load there and the real adapter is built before Stage P (OP-17). `stub` is the only
 * adapter until then.
 */
export function kycProviderFromEnv(
  env: Pick<ApiEnv, 'APP_STAGE' | 'KYC_ADAPTER'>,
  clock: Clock,
): KycProvider {
  kycAdapterOf(env);
  return new StubKycAdapter(clock);
}
