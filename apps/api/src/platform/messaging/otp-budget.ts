// OTP budgets (platform spec §14.6; arch §8.1; schema §3.1): kernel token buckets, keys built only from HMACs.
// `take()` is called by access (P2-03) and custody (P6-07) before they create a challenge; the global budget
// is taken inside `Messaging.sendAuthCode`, so no caller can bypass it.
import { OTP_BUDGETS, type RateLimit } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Config } from '../config/config.js';
import { Crypto } from '../crypto/crypto.js';
import { DomainError } from '../errors/domain-error.js';
import { Metrics } from '../metrics/metrics.js';
import { RateLimiter } from '../rate-limit/rate-limit.js';
import { Stage } from '../stage/stage.js';
import type { OtpBudgetInput, OtpBudgetResult, OtpBudgetScope } from './types.js';

export const GLOBAL_OTP_BUCKET = 'otp:global';

/**
 * First 5 digits of the national number. India (+91) drops its country code; for any other country code the
 * first 5 digits after `+` are used (country code included), which still groups numbers by range.
 */
export function phonePrefix(e164: string): string {
  const digits = e164.replace(/^\+/, '');
  return (digits.startsWith('91') && digits.length === 12 ? digits.slice(2) : digits).slice(0, 5);
}

@Injectable()
export class OtpBudget {
  constructor(
    private readonly rateLimiter: RateLimiter,
    private readonly crypto: Crypto,
    private readonly config: Config,
    private readonly stage: Stage,
    private readonly metrics: Metrics,
  ) {}

  /** Per number, IP, device and prefix, in that order; stops at the first refusal. Outside a transaction. */
  async take(input: OtpBudgetInput): Promise<OtpBudgetResult> {
    const { max, windowMinutes } = await this.config.get('CFG-OTP-RATE-LIMIT');
    const perPhone: RateLimit = { capacity: max, refillPerSecond: max / (windowMinutes * 60) };
    const hex = (b: Buffer): string => b.toString('hex');
    const buckets: [OtpBudgetScope, string, RateLimit][] = [
      ['phone', `otp:phone:${hex(this.crypto.blindIndex('PHONE', input.phone))}`, perPhone],
    ];
    if (input.ipHmac !== undefined) {
      buckets.push(['ip', `otp:ip:${hex(input.ipHmac)}`, OTP_BUDGETS.ip]);
    }
    if (input.deviceHash !== undefined) {
      buckets.push(['device', `otp:device:${hex(input.deviceHash)}`, OTP_BUDGETS.device]);
    }
    const prefix = hex(this.crypto.blindIndex('RATE_LIMIT', phonePrefix(input.phone)));
    buckets.push(['prefix', `otp:prefix:${prefix}`, OTP_BUDGETS.prefix]);
    for (const [scope, key, limit] of buckets) {
      const result = await this.takeOne(scope, key, limit);
      if (!result.ok) return result;
    }
    return { ok: true };
  }

  /** The global daily budget (size by APP_STAGE). Used by `Messaging.sendAuthCode` only. */
  takeGlobal(): Promise<OtpBudgetResult> {
    return this.takeOne('global', GLOBAL_OTP_BUCKET, OTP_BUDGETS.global[this.stage.current()]);
  }

  private async takeOne(
    scope: OtpBudgetScope,
    key: string,
    limit: RateLimit,
  ): Promise<OtpBudgetResult> {
    try {
      await this.rateLimiter.take(key, limit);
      return { ok: true };
    } catch (error) {
      if (!(error instanceof DomainError) || error.code !== 'RATE_LIMITED') throw error;
      this.metrics.emit('messaging.otp_budget_refusals', 1, 'Count', { scope });
      const retry = error.extra?.['retryAfterSeconds'];
      return { ok: false, scope, retryAfterSeconds: typeof retry === 'number' ? retry : 1 };
    }
  }
}
