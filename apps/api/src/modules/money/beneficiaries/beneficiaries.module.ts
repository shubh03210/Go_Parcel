import { type DynamicModule, Module } from '@nestjs/common';
import { Beneficiaries } from './application/beneficiaries.js';
import { BeneficiaryReads } from './application/beneficiary-reads.js';
import {
  BeneficiariesController,
  BeneficiaryRateLimit,
  BeneficiaryVerifyRateLimit,
} from './http/beneficiaries.controller.js';

export interface BeneficiariesModuleOptions {
  /** The process's one `AccessModule.forRoot({ serveHttp: true })` instance (OTP, selfie re-match, KYC, accounts). */
  readonly access: DynamicModule;
}

/**
 * Beneficiaries of `money` (money spec §12; P5-08): `Beneficiaries` (start, verify) and the `/me/beneficiaries`
 * routes. A dynamic module beside the static `MoneyModule`, because it needs the HTTP access instance (the selfie
 * re-match needs the KYC provider). The HTTP process imports it after `PaymentsModule` (it injects the global
 * `PAYMENT_PROVIDER` and `ProviderCalls`). Needs the global kernel providers Db, Clock, Config, Crypto, Outbox,
 * RateLimiter and Idempotency.
 */
@Module({})
export class BeneficiariesModule {
  static forRoot(options: BeneficiariesModuleOptions): DynamicModule {
    return {
      module: BeneficiariesModule,
      imports: [options.access],
      providers: [
        Beneficiaries,
        BeneficiaryReads,
        BeneficiaryRateLimit,
        BeneficiaryVerifyRateLimit,
      ],
      controllers: [BeneficiariesController],
    };
  }
}
