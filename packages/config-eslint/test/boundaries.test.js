// Architecture §6.3: the layer table, the call rule and the event-subscription rule.
import { describe, expect, it } from 'vitest';
import {
  LAYER,
  MAY_CALL,
  MODULES,
  canCall,
  canSubscribe,
  checkSubscriptions,
  publisherOf,
} from '../boundaries.js';

describe('layer table (§6.1)', () => {
  it('has the kernel and the nine modules', () => {
    expect(Object.keys(LAYER)).toHaveLength(10);
    expect(MODULES).toEqual([
      'access',
      'money',
      'network',
      'shipments',
      'custody',
      'marketplace',
      'trust',
      'backoffice',
      'comms',
    ]);
  });

  it('every module may call only strictly lower layers (or comms: anything)', () => {
    for (const [mod, targets] of Object.entries(MAY_CALL)) {
      if (mod === 'comms') continue;
      for (const t of targets) expect(LAYER[t]).toBeLessThan(LAYER[mod]);
    }
  });
});

describe('calls (§6.3 "May call")', () => {
  it.each([
    ['access', 'platform', true],
    ['money', 'access', true],
    ['network', 'access', true],
    ['network', 'money', false], // same table row lists only platform and access
    ['shipments', 'money', true],
    ['custody', 'shipments', true],
    ['custody', 'money', false], // not in custody's row
    ['marketplace', 'custody', true],
    ['trust', 'marketplace', true],
    ['backoffice', 'trust', true],
    ['access', 'money', false], // upward
    ['marketplace', 'trust', false], // upward
    ['money', 'money', true], // own module
    ['comms', 'backoffice', true], // consumer: read contracts of every module
    ['backoffice', 'comms', false],
    ['platform', 'access', false], // the kernel calls no module
  ])('%s → %s: %s', (from, to, allowed) => {
    expect(canCall(from, to)).toBe(allowed);
  });

  it('rejects unknown modules', () => {
    expect(() => canCall('payments', 'access')).toThrow(/Unknown module/);
  });
});

describe('event subscriptions (§6.3 "Events")', () => {
  // The flows of the AUD2-004 table that use events.
  it.each([
    ['money', 'money.dues.changed', true], // flow 2: own event (money.dues-policy)
    ['trust', 'marketplace.booking.custody_resolution_required', true], // flow 12
    ['trust', 'trust.dispute.final', true], // flow 6: own event
    ['backoffice', 'marketplace.reliability.threshold_reached', true], // flow 13
    ['backoffice', 'custody.delivery.early_delivered', true], // flow 15
    ['comms', 'trust.dispute.final', true], // consumer subscribes to everything
    ['marketplace', 'trust.dispute.final', false], // a lower module never learns of a higher action
    ['custody', 'marketplace.booking.accepted', false],
    ['access', 'money.dues.changed', false],
    ['money', 'comms.notification.sent', false], // comms is not below anyone
  ])('%s on %s: %s', (subscriber, event, allowed) => {
    expect(canSubscribe(subscriber, event)).toBe(allowed);
  });

  it('reads the publisher from <module>.<aggregate>.<fact>', () => {
    expect(publisherOf('custody.delivery.overdue')).toBe('custody');
    expect(() => publisherOf('custody.overdue')).toThrow(/<module>.<aggregate>.<fact>/);
    expect(() => publisherOf('payments.refund.created')).toThrow(/Unknown module/);
  });

  it('registry check reports each forbidden subscription', () => {
    expect(
      checkSubscriptions([
        { module: 'backoffice', event: 'custody.delivery.early_delivered', handler: 'OpenReview' },
        { module: 'marketplace', event: 'trust.dispute.final', handler: 'MarkClosed' },
      ]),
    ).toEqual([
      'marketplace (6) may not subscribe to trust.dispute.final (published by trust, 7) — handler MarkClosed',
    ]);
  });
});
