// The train-data, routing and OCR adapters the environment names (network spec §6.2); env.ts has already checked the
// variables. Throws at startup when an adapter cannot run: `sandbox` (the slot stays empty until the vendor is chosen,
// OQ-19, OP-23) and, when APP_STAGE = pilot, the fakes and the stub (`networkAdaptersOf`).
import { type ApiEnv, networkAdaptersOf, type WorkerEnv } from '@goparcel/contracts';
import type { Clock } from '../../../../platform/clock/index.js';
import type { RoutingProvider, TicketOcrProvider, TrainDataProvider } from '../domain/ports.js';
import { FakeRoutingAdapter } from './fake-routing.js';
import { FakeTrainDataAdapter } from './fake-train-data.js';
import { StubTicketOcrAdapter } from './stub-ticket-ocr.js';

/** Builds each adapter once Nest has the process's Clock (the fake's running-status timeline reads it). */
export interface NetworkAdapterFactories {
  readonly trainData: (clock: Clock) => TrainDataProvider;
  readonly routing: (clock: Clock) => RoutingProvider;
  readonly ticketOcr: (clock: Clock) => TicketOcrProvider;
}

/** The fakes and the stub: the default of local, ci and Stage A, and of tests that pass nothing. */
export const FAKE_NETWORK_ADAPTERS: NetworkAdapterFactories = {
  trainData: (clock) => new FakeTrainDataAdapter(clock),
  routing: () => new FakeRoutingAdapter(),
  ticketOcr: () => new StubTicketOcrAdapter(),
};

type NetworkEnv = Pick<
  ApiEnv | WorkerEnv,
  'APP_ENV' | 'APP_STAGE' | 'TRAIN_DATA_ADAPTER' | 'ROUTING_ADAPTER' | 'TICKET_OCR_ADAPTER'
>;

const notBuilt = (variable: string): Error =>
  new Error(
    `${variable}=sandbox: the sandbox adapter is written when the vendor is chosen (network spec §6.2, OQ-19); ` +
      'use the fake until then',
  );

export function networkAdaptersFromEnv(env: NetworkEnv): NetworkAdapterFactories {
  const chosen = networkAdaptersOf(env);
  if (chosen.trainData === 'sandbox') throw notBuilt('TRAIN_DATA_ADAPTER');
  if (chosen.routing === 'sandbox') throw notBuilt('ROUTING_ADAPTER');
  if (chosen.ticketOcr === 'sandbox') throw notBuilt('TICKET_OCR_ADAPTER');
  return FAKE_NETWORK_ADAPTERS;
}

/**
 * Stage A guard (platform spec §7.6; network spec §6.2): the vendor credentials. Until the vendor fixes how a sandbox
 * key is told from a live one, any key set counts as live (fail closed), so alpha refuses to start with one.
 */
export const NETWORK_CREDENTIALS = [
  { adapter: 'network.train-data', variable: 'TRAIN_DATA_API_KEY' },
  { adapter: 'network.routing', variable: 'ROUTING_API_KEY' },
  { adapter: 'network.ticket-ocr', variable: 'TICKET_OCR_API_KEY' },
] as const;
