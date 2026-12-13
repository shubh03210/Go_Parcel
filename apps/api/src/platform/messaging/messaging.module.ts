import { type DynamicModule, Module } from '@nestjs/common';
import { MessagingAdapter } from './adapter.js';
import { MessagingAlerts } from './alerts.js';
import { AlphaAllowList } from './allow-list.js';
import { DeliveryReports } from './delivery-reports.js';
import { DispatchStore } from './dispatch-store.js';
import { Messaging } from './messaging.js';
import { MessagingHealth } from './messaging-health.js';
import { MESSAGING_OPTIONS, type MessagingOptions } from './options.js';
import { OtpBudget } from './otp-budget.js';
import { WhatsAppWebhookController } from './webhook.controller.js';

/**
 * Both processes; needs the global Db, Clock, Crypto, Config, Stage, RateLimiter, Outbox, Metrics and
 * MessagingIncidents. `serveWebhook` adds the WhatsApp webhook in the HTTP process (with
 * `captureWebhookRawBody(app)`); the worker schedules `platform.messaging-health` from PlatformJobs.
 */
@Module({})
export class MessagingModule {
  static forRoot(
    options: MessagingOptions,
    process: { readonly serveWebhook?: boolean } = {},
  ): DynamicModule {
    return {
      module: MessagingModule,
      global: true,
      controllers: process.serveWebhook === true ? [WhatsAppWebhookController] : [],
      providers: [
        { provide: MESSAGING_OPTIONS, useValue: options },
        { provide: MessagingAdapter, useValue: options.adapter },
        MessagingAlerts,
        AlphaAllowList,
        DispatchStore,
        DeliveryReports,
        OtpBudget,
        Messaging,
        MessagingHealth,
      ],
      exports: [Messaging, OtpBudget, MessagingHealth, DeliveryReports, MessagingAdapter],
    };
  }
}
