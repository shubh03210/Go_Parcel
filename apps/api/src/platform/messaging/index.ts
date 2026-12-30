export {
  type DeliverResult,
  MessagingAdapter,
  type ProviderFailure,
  type TemplateMessage,
} from './adapter.js';
export { MESSAGING_ALERT_REPEAT_MS, MESSAGING_ALERTS, MessagingAlerts } from './alerts.js';
export { AlphaAllowList } from './allow-list.js';
export { type BreakerState, CircuitBreaker } from './circuit-breaker.js';
export { CONSOLE_KEEP, type ConsoleMessage, ConsoleMessagingAdapter } from './console-adapter.js';
export {
  DeliveryReports,
  PROVIDER_STATUSES,
  type ProviderStatus,
  type ReportOutcome,
  type StatusReport,
} from './delivery-reports.js';
export { CIRCUIT_GAUGE_MS, Messaging } from './messaging.js';
export { messagingAdapterFromEnv, messagingConfigFromEnv } from './messaging-from-env.js';
export { type ChannelHealth, MessagingHealth } from './messaging-health.js';
export { MessagingModule } from './messaging.module.js';
export { MESSAGING_OPTIONS, type MessagingOptions, type WebhookSecrets } from './options.js';
export { GLOBAL_OTP_BUCKET, OtpBudget, phonePrefix } from './otp-budget.js';
export {
  captureWebhookRawBody,
  rawBodyMiddleware,
  type RequestWithRawBody,
  WEBHOOK_BODY_LIMIT_BYTES,
  WEBHOOKS_PATH,
} from './raw-body.js';
export type {
  MessageSubject,
  OtpBudgetInput,
  OtpBudgetResult,
  OtpBudgetScope,
  SendAuthCodeInput,
  SendResult,
  SendTemplateInput,
} from './types.js';
export { UNKNOWN_REPORT_RETRY_MS, WhatsAppWebhookController } from './webhook.controller.js';
export {
  AUTH_TIMEOUT_MS,
  classifyGraphError,
  GRAPH_API_VERSION,
  TEMPLATE_TIMEOUT_MS,
  WhatsAppCloudMessagingAdapter,
  type WhatsAppCloudConfig,
} from './whatsapp-cloud-adapter.js';
