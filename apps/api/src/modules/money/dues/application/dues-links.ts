// Dues payment links (money spec §10.3; PAY-009 "one open link"; arch §8.5.2 criterion 3; P5-07):
// `POST /me/dues/payment-link` and the handler `money.cancel-link`. A link's amount is the person's whole outstanding
// dues O (both roles, written-off included) at creation; an OPEN, unexpired link of the same amount is reused,
// otherwise it is CANCELLED (outbox `money.link.cancel_due`, cancelled at the provider after commit) and a new one
// opens for O, expiring after `CFG-DUES-LINK-TTL` (OP-7). Provider calls run outside any transaction (§5.4).
import type { EventPayload } from '@goparcel/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db, sqlStateOf } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { OnEvent, Outbox } from '../../../../platform/outbox/index.js';
import { PAYMENT_RETRY_AFTER_SECONDS } from '../../payments/application/checkout.js';
import { ProviderCalls } from '../../payments/application/provider-calls.js';
import { ProviderTruth } from '../../payments/application/provider-truth.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
  type ProviderPaymentLink,
} from '../../payments/infrastructure/provider/port.js';
import {
  insertLink,
  linkById,
  type LinkRow,
  openLinkOfPerson,
  partyDues,
  setLinkProvider,
  transitionLink,
} from '../infrastructure/dues.sql.js';
import { DuesLinkPayments, LINK_AGGREGATE } from './link-payments.js';

const HOUR_MS = 60 * 60_000;
const USER = (id: string) => ({ type: 'USER', id }) as const;

/** The body of `POST /me/dues/payment-link` (money spec §10.3 step 4). */
export interface DuesLinkView {
  readonly linkId: string;
  readonly amountPaise: number;
  readonly expiresAt: string;
  readonly url: string;
}

@Injectable()
export class DuesLinks {
  private readonly logger = new Logger('DuesLinks');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly calls: ProviderCalls,
    private readonly truth: ProviderTruth,
    private readonly payments: DuesLinkPayments,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * §10.3: `created` = a new link (201), else the reused one (200). `NO_DUES_OWED` when nothing is owed;
   * `PAYMENT_UNAVAILABLE` (503) when the provider cannot be reached (the OPEN link is reused on the next call).
   */
  async request(personId: string): Promise<{ created: boolean; view: DuesLinkView }> {
    if (this.db.inTransaction()) return this.db.detached(() => this.request(personId));
    const { link, created } = await this.openFor(personId);
    const url = link.checkout_url ?? (await this.ensureAtProvider(link));
    return {
      created,
      view: {
        linkId: link.id,
        amountPaise: link.amount_paise,
        expiresAt: link.expires_at.toISOString(),
        url,
      },
    };
  }

  /** §10.3 step 2: reuse, or cancel and open. Two concurrent first calls: the partial unique index lets one win. */
  private async openFor(personId: string): Promise<{ link: LinkRow; created: boolean }> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.db.tx(() => this.openInTx(personId));
      } catch (error) {
        if (sqlStateOf(error) !== '23505' || attempt >= 3) throw error;
      }
    }
  }

  private async openInTx(personId: string): Promise<{ link: LinkRow; created: boolean }> {
    const [dues] = await this.db.query(partyDues, personId);
    const owed = Number(dues?.total_outstanding_paise ?? 0);
    if (owed <= 0) throw new DomainError('NO_DUES_OWED');
    const now = this.clock.now();
    const [open] = await this.db.query(openLinkOfPerson, personId);
    if (open !== undefined) {
      await this.db.lockSet([{ table: 'pay_dues_payment_link', keys: [open.id] }]);
      const [current] = await this.db.query(linkById, open.id);
      if (current?.status === 'OPEN') {
        if (current.expires_at.getTime() > now.getTime() && current.amount_paise === owed) {
          return { link: current, created: false };
        }
        if ((await this.db.query(transitionLink, current.id, 'OPEN', 'CANCELLED', now)).length) {
          await this.payments.linkEvent(
            current.id,
            'OPEN',
            'CANCELLED',
            current.amount_paise === owed ? 'EXPIRED_REPLACED' : 'AMOUNT_CHANGED',
            USER(personId),
          );
          await this.outbox.emit({
            name: 'money.link.cancel_due',
            aggregateType: LINK_AGGREGATE,
            aggregateId: current.id,
            payload: { linkId: current.id },
          });
        }
      }
    }
    const ttlHours = await this.config.get('CFG-DUES-LINK-TTL');
    const id = uuidv7();
    await this.db.execute(
      insertLink,
      id,
      now,
      personId,
      owed,
      new Date(now.getTime() + ttlHours * HOUR_MS),
    );
    await this.payments.linkEvent(id, null, 'OPEN', 'REQUESTED', USER(personId));
    const [link] = await this.db.query(linkById, id);
    if (link === undefined) throw new Error('dues link not found after insert');
    return { link, created: true };
  }

  /** §10.3 step 3: `createPaymentLink`; TIMEOUT → `fetchPaymentLink`; still unknown → 503. Stores id and URL. */
  private async ensureAtProvider(link: LinkRow): Promise<string> {
    const created = await this.provider.createPaymentLink(
      link.ref,
      link.amount_paise,
      link.expires_at,
    );
    await this.calls.record(
      {
        kind: 'PAYMENT_LINK',
        target: { type: 'DUES_PAYMENT_LINK', id: link.id },
        ref: link.ref,
        providerRef: created.data?.id ?? null,
      },
      created,
    );
    let at: ProviderPaymentLink | undefined = created.outcome === 'OK' ? created.data : undefined;
    if (at === undefined && created.outcome === 'TIMEOUT') {
      const fetched = await this.provider.fetchPaymentLink(link.ref);
      if (fetched.outcome === 'OK') at = fetched.data;
    }
    if (at === undefined) {
      throw new DomainError('PAYMENT_UNAVAILABLE', {
        retryAfterSeconds: PAYMENT_RETRY_AFTER_SECONDS,
      });
    }
    await this.db.execute(setLinkProvider, link.id, at.id, at.url, this.clock.now());
    const [stored] = await this.db.query(linkById, link.id);
    return stored?.checkout_url ?? at.url;
  }

  /**
   * Handler `money.cancel-link` (§10.3, §17.2): cancels the replaced link at the provider. A link the provider never
   * created → nothing; already paid there ("paid anyway") → its payment is applied (§10.4); TIMEOUT → throw, so the
   * job retries.
   */
  async cancelAtProvider(linkId: string): Promise<void> {
    const [link] = await this.db.query(linkById, linkId);
    if (link === undefined || link.status === 'OPEN' || link.status === 'PAID') return;
    const result = await this.provider.cancelPaymentLink(link.ref);
    await this.calls.record(
      {
        kind: 'LINK_CANCEL',
        target: { type: 'DUES_PAYMENT_LINK', id: link.id },
        ref: link.ref,
        providerRef: result.data?.id ?? null,
      },
      result,
    );
    if (result.outcome === 'NOT_FOUND') return;
    if (result.outcome === 'TIMEOUT') {
      throw new Error(`dues link ${linkId}: provider cancel timed out; the job retries`);
    }
    if (result.outcome === 'FAILED' || result.data?.payments.some((p) => p.status === 'CAPTURED')) {
      // The provider refused the cancel (already paid) or reports a payment: apply what it says.
      this.logger.warn({ msg: 'replaced dues link was paid at the provider', linkId });
      await this.truth.applyLinkStatus(linkId);
    }
  }
}

/** Handler `money.cancel-link` on `money.link.cancel_due`, after the replacing transaction committed. */
@Injectable()
export class CancelLinkHandler {
  constructor(private readonly links: DuesLinks) {}

  @OnEvent('money.link.cancel_due', { handler: 'money.cancel-link' })
  async onCancelDue(payload: EventPayload<'money.link.cancel_due'>): Promise<void> {
    await this.links.cancelAtProvider(payload.linkId);
  }
}
