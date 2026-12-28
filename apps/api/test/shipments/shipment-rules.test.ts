// Pure shipment rules (shipments spec §3, §4.1, §5.1, §5.2; Plan P3-06): the SHIP-006 transition table (T-SHP-26,
// unit part), the autosave field checks, publish completeness and the declaration.
import {
  CURRENT_DECLARATION_TEXT_VERSION,
  DECLARATION_TEXT_VERSIONS,
  SHIPMENT_STATE_CAUSES,
  SHIPMENT_STATUSES,
  type ShipmentStatus,
} from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import {
  CANCELLABLE_STATUSES,
  checkDeclaration,
  completenessIssues,
  decodeCursor,
  type DraftFacts,
  draftFieldIssues,
  encodeCursor,
  isAllowedTransition,
  SHIPMENT_TRANSITIONS,
} from '../../src/modules/shipments/shipments/domain/shipment-rules.js';

const NOW = new Date('2026-12-28T00:00:00Z');
const at = (hours: number): Date => new Date(NOW.getTime() + hours * 3_600_000);
const limit = (): number => 2000;

const complete: DraftFacts = {
  originCityId: 'a',
  destinationCityId: 'b',
  sizeClass: 'S',
  weightG: 1500,
  categoryId: 'c',
  description: 'Two books',
  declaredValuePaise: 1000,
  windowStart: at(24),
  windowEnd: at(72),
  recipientIsSender: false,
  recipientHasContact: true,
  recipientConsent: true,
  paymentMethod: 'ONLINE',
};

describe('shipment rules (P3-06)', () => {
  it('T-SHP-26 (unit): the SHIP-006 table allows exactly the §3 transitions', () => {
    const allowed = new Set([
      'DRAFT>OPEN',
      'OPEN>DRAFT',
      'DRAFT>CANCELLED',
      'OPEN>CANCELLED',
      'OPEN>EXPIRED',
      'OPEN>LOCKED',
      'LOCKED>OPEN',
      'LOCKED>IN_DELIVERY',
      'IN_DELIVERY>CLOSED',
      'CLOSED>IN_DELIVERY',
    ]);
    for (const from of SHIPMENT_STATUSES) {
      for (const to of SHIPMENT_STATUSES) {
        expect(isAllowedTransition(from, to), `${from} → ${to}`).toBe(allowed.has(`${from}>${to}`));
      }
    }
    // Every cause is a contracts name; cancel only from DRAFT and OPEN.
    for (const t of SHIPMENT_TRANSITIONS) {
      expect(SHIPMENT_STATE_CAUSES as readonly string[]).toContain(t.cause);
    }
    expect([...CANCELLABLE_STATUSES].sort()).toEqual(['DRAFT', 'OPEN'] satisfies ShipmentStatus[]);
  });

  it('autosave checks only touched fields: same city, class weight, window order and past window', () => {
    const facts = { ...complete, destinationCityId: 'a', weightG: 2500, windowEnd: at(-1) };
    const options = { now: NOW, maxWeightG: limit };
    expect(draftFieldIssues(facts, new Set(['fragile']), options)).toEqual([]);
    expect(
      draftFieldIssues(facts, new Set(['destinationCityId', 'weightG', 'windowEnd']), options),
    ).toEqual([
      { path: 'destinationCityId', code: 'same_city' },
      { path: 'weightG', code: 'above_class_limit' },
      { path: 'windowEnd', code: 'window_order' },
      { path: 'windowEnd', code: 'window_past' },
    ]);
    // Changing only the start re-checks the order, not the past.
    expect(draftFieldIssues(facts, new Set(['windowStart']), options)).toEqual([
      { path: 'windowEnd', code: 'window_order' },
    ]);
  });

  it('completeness (§5.2): every field, a recipient with consent, a window ending in the future', () => {
    const options = { now: NOW, maxWeightG: limit };
    expect(completenessIssues(complete, options)).toEqual([]);
    expect(
      completenessIssues(
        { ...complete, recipientIsSender: true, recipientHasContact: false },
        options,
      ),
    ).toEqual([]);
    expect(
      completenessIssues(
        {
          ...complete,
          sizeClass: null,
          recipientHasContact: false,
          recipientConsent: false,
          windowStart: at(-48),
          windowEnd: at(0),
        },
        options,
      ),
    ).toEqual([
      { path: 'sizeClass', code: 'required' },
      { path: 'recipient', code: 'required' },
      { path: 'recipient.consent', code: 'consent_required' },
      { path: 'windowEnd', code: 'window_past' },
    ]);
  });

  it('the declaration (§5.1): present, accepted, current version, typed name 2–80 after trimming', () => {
    const valid = {
      textVersion: CURRENT_DECLARATION_TEXT_VERSION,
      typedName: '  Asha Verma ',
      accepted: true,
    };
    expect(CURRENT_DECLARATION_TEXT_VERSION).toBe(DECLARATION_TEXT_VERSIONS.at(-1));
    expect(checkDeclaration(valid)).toEqual({ ok: true, typedName: 'Asha Verma' });
    expect(checkDeclaration(undefined)).toEqual({
      ok: false,
      issues: [{ path: 'declaration', code: 'missing' }],
    });
    expect(checkDeclaration({ textVersion: 'old', typedName: 'A', accepted: false })).toEqual({
      ok: false,
      issues: [
        { path: 'declaration', code: 'not_accepted' },
        { path: 'declaration', code: 'old_version' },
        { path: 'declaration', code: 'name_length' },
      ],
    });
    expect(checkDeclaration({ ...valid, typedName: 'A'.repeat(80) }).ok).toBe(true);
  });

  it('list cursors round-trip; garbage is refused', () => {
    const id = '0194f6a0-0000-7000-8000-000000000001';
    expect(decodeCursor(encodeCursor(NOW, id))).toEqual({ createdAt: NOW, id });
    expect(decodeCursor('bad')).toBeNull();
  });
});
