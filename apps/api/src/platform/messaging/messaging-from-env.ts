import {
  type ApiEnv,
  messagingAdapterOf,
  parseAlphaAllowList,
  type WorkerEnv,
} from '@goparcel/contracts';
import type { MessagingAdapter } from './adapter.js';
import { ConsoleMessagingAdapter } from './console-adapter.js';
import type { MessagingOptions } from './options.js';
import { WhatsAppCloudMessagingAdapter } from './whatsapp-cloud-adapter.js';

type MessagingEnv = Pick<
  ApiEnv | WorkerEnv,
  | 'APP_ENV'
  | 'MESSAGING_ADAPTER'
  | 'WHATSAPP_API_KEY'
  | 'WHATSAPP_PHONE_NUMBER_ID'
  | 'WHATSAPP_GRAPH_URL'
  | 'MESSAGING_ALPHA_ALLOWLIST'
> &
  Partial<Pick<ApiEnv, 'WHATSAPP_APP_SECRET' | 'WHATSAPP_WEBHOOK_VERIFY_TOKEN'>>;

/** The adapter `MESSAGING_ADAPTER` names (env.ts has already checked its variables). */
export function messagingAdapterFromEnv(env: MessagingEnv): MessagingAdapter {
  const name = messagingAdapterOf(env);
  if (name === 'console') return new ConsoleMessagingAdapter(env.APP_ENV === 'local');
  if (env.WHATSAPP_API_KEY === undefined || env.WHATSAPP_PHONE_NUMBER_ID === undefined) {
    throw new Error(
      'MESSAGING_ADAPTER=whatsapp-cloud needs WHATSAPP_API_KEY and WHATSAPP_PHONE_NUMBER_ID',
    );
  }
  return new WhatsAppCloudMessagingAdapter({
    graphUrl: env.WHATSAPP_GRAPH_URL,
    apiKey: env.WHATSAPP_API_KEY,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
  });
}

/** Messaging options from the validated environment; webhook secrets only where the API env has them. */
export function messagingConfigFromEnv(env: MessagingEnv): MessagingOptions {
  const parsed = parseAlphaAllowList(env.MESSAGING_ALPHA_ALLOWLIST ?? '');
  if ('problems' in parsed) throw new Error('MESSAGING_ALPHA_ALLOWLIST is invalid');
  const webhook =
    env.WHATSAPP_APP_SECRET !== undefined && env.WHATSAPP_WEBHOOK_VERIFY_TOKEN !== undefined
      ? { appSecret: env.WHATSAPP_APP_SECRET, verifyToken: env.WHATSAPP_WEBHOOK_VERIFY_TOKEN }
      : undefined;
  return { adapter: messagingAdapterFromEnv(env), allowList: parsed.numbers, webhook };
}
