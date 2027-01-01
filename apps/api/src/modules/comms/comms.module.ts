import { type DynamicModule, Module, type OnModuleInit } from '@nestjs/common';
import { OrphanChecks } from '../../platform/maintenance/index.js';
import { SweeperRegistry } from '../../platform/sweep/index.js';
import { CommsAlerts } from './application/comms-alerts.js';
import { RecordDeliveryReport } from './application/delivery-report.js';
import { NotificationConsumer } from './application/notification-consumer.js';
import { RetrySweeper } from './application/retry-sweeper.js';
import { WhatsAppSender } from './application/whatsapp-sender.js';
import { RecipientLinks } from './application/recipient-links.js';
import { DeliveryNotifications } from './application/delivery-notifications.js';
import { CommsRecipientLinks, CommsRetention } from './contracts/index.js';
import { USER_ORPHAN_CHECK } from './infrastructure/notification.sql.js';

export interface CommsModuleOptions {
  /**
   * The process's one `AccessModule` instance (as AppModule passes it to AuthzModule): comms calls access's read
   * contracts `getNotificationPreferences` and `getContactForNotification` (comms spec §9.1).
   */
  readonly access: DynamicModule;
  /**
   * The process's CustodyModule instance (P6-02): `custody.deliveries.byBooking` / `get` and `getRecipientLink` for
   * the recipient link (§6.2).
   */
  readonly custody: DynamicModule;
  /** The process's ShipmentsModule instance (P6-02): `shipments.getRecipientContact` for recipient rows (§6.2). */
  readonly shipments: DynamicModule;
}

/**
 * `comms` (consumer, C; architecture §6.1, comms specification). P2-09: the notification core, worker only — the
 * event handlers of §7, the retry sweeper `comms.sweep-retry`, the orphan check of `ntf_notification.user_id` and
 * the retention contract. P6-02: the recipient link (`comms.notify-recipient-link`, `CommsRecipientLinks`, §6.2). The in-app endpoints (§8) join the HTTP process in P7-07 (OP-10). Needs the global kernel
 * providers (Db, Clock, Config, Outbox, Metrics, Messaging, SweeperRegistry, OrphanChecks).
 */
@Module({})
export class CommsModule implements OnModuleInit {
  constructor(
    private readonly sweepers: SweeperRegistry,
    private readonly orphanChecks: OrphanChecks,
    private readonly retry: RetrySweeper,
  ) {}

  static forRoot(options: CommsModuleOptions): DynamicModule {
    return {
      module: CommsModule,
      imports: [options.access, options.custody, options.shipments],
      providers: [
        CommsAlerts,
        NotificationConsumer,
        WhatsAppSender,
        RecordDeliveryReport,
        RetrySweeper,
        RecipientLinks,
        DeliveryNotifications,
        CommsRetention,
        CommsRecipientLinks,
      ],
      exports: [CommsRetention, CommsRecipientLinks],
    };
  }

  onModuleInit(): void {
    this.sweepers.register(this.retry);
    this.orphanChecks.register(USER_ORPHAN_CHECK);
  }
}
