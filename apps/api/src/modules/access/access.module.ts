import { type DynamicModule, Module } from '@nestjs/common';
import { IdempotencyModule } from '../../platform/idempotency/index.js';
import { OtpIssuer } from './application/otp-issuer.js';
import { OtpVerifier } from './application/otp-verifier.js';
import { RecordOtpDelivery } from './application/record-otp-delivery.js';
import { AccessOtp } from './contracts/index.js';
import { OtpController } from './http/otp.controller.js';

/**
 * `access` (L1; architecture §6.1, access spec): identity, profile, KYC. Calls only the kernel: its providers are
 * global, except `Idempotency` (after-rollback hooks of the OTP verify, §4.2). `serveHttp` adds the user routes in the HTTP process; the worker loads the module for its event
 * handlers (`access.record-otp-delivery`) and the contracts.
 */
@Module({})
export class AccessModule {
  static forRoot(process: { readonly serveHttp?: boolean } = {}): DynamicModule {
    return {
      module: AccessModule,
      imports: [IdempotencyModule],
      controllers: process.serveHttp === true ? [OtpController] : [],
      providers: [OtpIssuer, OtpVerifier, RecordOtpDelivery, AccessOtp],
      exports: [AccessOtp, OtpVerifier],
    };
  }
}
