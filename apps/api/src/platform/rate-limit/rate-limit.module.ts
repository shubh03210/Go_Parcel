import { Global, Module } from '@nestjs/common';
import { RateLimiter } from './rate-limit.js';

/** Both processes; modules take their own buckets (OTP, code entry, recipient token) from P2. */
@Global()
@Module({ providers: [RateLimiter], exports: [RateLimiter] })
export class RateLimitModule {}
