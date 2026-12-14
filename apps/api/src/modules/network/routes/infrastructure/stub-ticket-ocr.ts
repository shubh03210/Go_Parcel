// `StubTicketOcrAdapter` (TICKET_OCR_ADAPTER=stub; network spec §4.5 step 4, §6.2; TRIP-002 "A (manual)"): answers
// ProviderUnavailable, so every ticket goes to manual review in Stage A. Tests can queue results. The ticket image
// is never read or sent anywhere.
import {
  PROVIDER_UNAVAILABLE,
  type ProviderUnavailable,
  TicketOcrProvider,
  type TicketOcrResult,
} from '../domain/ports.js';

export class StubTicketOcrAdapter extends TicketOcrProvider {
  readonly name = 'stub';
  private readonly queued: (TicketOcrResult | ProviderUnavailable)[] = [];

  /** Tests: the next `extract` answers this. */
  next(result: TicketOcrResult | ProviderUnavailable): void {
    this.queued.push(result);
  }

  // The stub ignores the file and the mode (the parameters are omitted; the port's signature still applies).
  extract(): Promise<TicketOcrResult | ProviderUnavailable> {
    return Promise.resolve(this.queued.shift() ?? PROVIDER_UNAVAILABLE);
  }
}
