// Channel health (platform spec §14.9, OP-12; arch §8.9, §14.5; PRD PD-29): worker job
// `platform.messaging-health`, every minute. Reads `whatsapp-cloud` dispatch rows (SUPPRESSED excluded; rows
// failed with class RECIPIENT never count, in either share) and opens the messaging incident when WhatsApp
// is failing. It never closes one: closing is an ops command (backoffice P9-03).
import { MESSAGING_CHANNEL_HEALTH as H } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { Metrics } from '../metrics/metrics.js';
import { MessagingIncidents } from '../switches/messaging-incidents.js';
import { MESSAGING_ALERTS, MessagingAlerts } from './alerts.js';

const MINUTE_MS = 60_000;

// $1 send window start, $2/$3 delivery window [from, to), $4 lower bound of requested_at (uses the index).
const counts = defineSql<
  [Date, Date, Date, Date],
  { requested: number; failed: number; sent: number; delivered: number }
>(`
  SELECT count(*) FILTER (WHERE requested_at >= $1::timestamptz)::int AS requested,
         count(*) FILTER (WHERE requested_at >= $1::timestamptz AND status = 'FAILED'
                            AND failure_class IN ('PROVIDER', 'CONFIGURATION', 'CIRCUIT_OPEN'))::int AS failed,
         count(*) FILTER (WHERE sent_at >= $2::timestamptz AND sent_at < $3::timestamptz)::int AS sent,
         count(*) FILTER (WHERE sent_at >= $2::timestamptz AND sent_at < $3::timestamptz
                            AND status IN ('DELIVERED', 'READ'))::int AS delivered
    FROM app.plt_message_dispatch
   WHERE requested_at >= $4::timestamptz
     AND adapter = 'whatsapp-cloud'
     AND status <> 'SUPPRESSED'
     AND failure_class IS DISTINCT FROM 'RECIPIENT'`);

export interface ChannelHealth {
  readonly requested: number;
  readonly failed: number;
  readonly sent: number;
  readonly delivered: number;
  readonly sendFailing: boolean;
  readonly deliveryFailing: boolean;
  /** Enough volume in at least one signal to call the channel healthy. */
  readonly decided: boolean;
  /** What the run did. */
  readonly action: 'opened' | 'still-failing' | 'healthy-again' | 'none';
}

@Injectable()
export class MessagingHealth {
  private readonly logger = new Logger('MessagingHealth');
  /** The incident the "healthy again" alert was raised for (once per incident, per process). */
  private healthyAlertedFor: string | null = null;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly incidents: MessagingIncidents,
    private readonly alerts: MessagingAlerts,
    private readonly metrics: Metrics,
  ) {}

  async run(): Promise<ChannelHealth> {
    const now = this.clock.now().getTime();
    const at = (minutes: number): Date => new Date(now - minutes * MINUTE_MS);
    const [row] = await this.db.query(
      counts,
      at(H.sendWindowMinutes),
      at(H.deliveryWindowToMinutes),
      at(H.deliveryWindowFromMinutes),
      // Sent at most a minute after it was requested (timeouts are 5 s and 10 s).
      at(Math.max(H.sendWindowMinutes, H.deliveryWindowToMinutes) + 1),
    );
    const c = row ?? { requested: 0, failed: 0, sent: 0, delivered: 0 };
    const sendDecided = c.requested >= H.minRequested;
    const deliveryDecided = c.sent >= H.minSent;
    const sendFailing = sendDecided && c.failed / c.requested >= H.failingShare;
    const deliveryFailing = deliveryDecided && c.delivered / c.sent < H.deliveredShare;
    const facts = { ...c, sendFailing, deliveryFailing };

    let action: ChannelHealth['action'] = 'none';
    let openId = await this.incidents.current('WHATSAPP_FAILING');
    if (sendFailing || deliveryFailing) {
      if (openId === null) {
        openId = await this.incidents.open('WHATSAPP_FAILING', 'SYSTEM');
        if (openId !== null) {
          action = 'opened';
          this.alerts.raise(
            MESSAGING_ALERTS.channelFailing,
            'WhatsApp channel failing — messaging incident opened',
            { incidentId: openId, ...facts },
            true,
          );
        }
      } else {
        action = 'still-failing';
        this.alerts.raise(MESSAGING_ALERTS.channelFailing, 'WhatsApp channel still failing', {
          incidentId: openId,
          ...facts,
        });
      }
    } else if (
      openId !== null &&
      (sendDecided || deliveryDecided) &&
      this.healthyAlertedFor !== openId
    ) {
      action = 'healthy-again';
      this.healthyAlertedFor = openId;
      this.alerts.raise(
        MESSAGING_ALERTS.channelHealthy,
        'WhatsApp channel looks healthy again — close the incident when confirmed',
        { incidentId: openId, ...facts },
        true,
      );
    }
    this.metrics.emit('messaging.incident_open', openId === null ? 0 : 1, 'Count');
    if (action !== 'none') this.logger.log({ msg: `channel health: ${action}`, ...facts });
    return { ...facts, decided: sendDecided || deliveryDecided, action };
  }
}
