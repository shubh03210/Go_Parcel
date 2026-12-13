// Handler `access.record-otp-delivery` (access spec §4.5, §13.2; platform spec §14.8, OP-10; AUTH-001 AC 2):
// a FAILED delivery report for an OTP challenge is recorded on the challenge. Reports for other subjects and
// DELIVERED reports change nothing; a failure never triggers another send. Runs in the worker, in the kernel's
// handler transaction (platform spec §5.3).
import type { EventPayload } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { OnEvent } from '../../../platform/outbox/index.js';
import { markDeliveryFailed } from '../infrastructure/otp-challenge.sql.js';

@Injectable()
export class RecordOtpDelivery {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  @OnEvent('platform.message.delivery_reported', { handler: 'access.record-otp-delivery' })
  async handle(payload: EventPayload<'platform.message.delivery_reported'>): Promise<void> {
    if (payload.subjectType !== 'idn_otp_challenge' || payload.status !== 'FAILED') return;
    await this.db.execute(markDeliveryFailed, payload.subjectId, this.clock.now());
  }
}
