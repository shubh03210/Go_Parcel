// Configuration registry (architecture §12; platform spec §6.1; PRD Appendix A, ADMIN-007). Every key of
// PRD Appendix A is here with its Zod schema, unit, owning module and PRD status; test T-CFG-01 fails if
// the registry and the PRD disagree. Values live in plt_config_value, set from
// apps/api/prisma/config/config.yaml by `config:apply`; `proposed` is the PRD's proposed value, used only
// to write that file and never read at runtime. `alphaDraft` is a product-owner value for Stage A only on a
// TBD key (shipments OP-9, network OP-22, marketplace OP-1): config.yaml carries it in alpha, and the Stage P
// startup check treats a stored value equal to it as not set, so Stage P still needs the final value.
//
// Units follow the schema conventions (schema §1.2): money in integer paise, percentages in basis points
// (15 % = 1500), weights in grams, lengths in millimetres; durations in the unit the PRD states.
import { z } from 'zod';

export const CONFIG_STATUSES = ['CONFIRMED', 'PROPOSED', 'TBD'] as const;
export type ConfigStatus = (typeof CONFIG_STATUSES)[number];

export const CONFIG_UNITS = [
  'SECONDS',
  'MINUTES',
  'HOURS',
  'DAYS',
  'YEARS',
  'COUNT',
  'PAISE',
  'BASIS_POINTS',
  'KILOBYTES',
  'BOOLEAN',
  'STRUCTURE',
] as const;
export type ConfigUnit = (typeof CONFIG_UNITS)[number];

/** Owning module (architecture §6.1). */
export type ConfigOwner =
  | 'platform'
  | 'access'
  | 'money'
  | 'network'
  | 'shipments'
  | 'custody'
  | 'marketplace'
  | 'trust'
  | 'backoffice'
  | 'comms';

export const TRAVEL_MODES = ['TRAIN', 'BUS', 'CAR'] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];
export const SIZE_CLASSES = ['S', 'M', 'L'] as const;
export type SizeClass = (typeof SIZE_CLASSES)[number];

const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();
const paise = nonNegativeInt;
const basisPoints = z.number().int().min(0).max(10_000);
const sizeClass = z.enum(SIZE_CLASSES);

/** Largest parcel of a size class: dimensions and weight (shipments OP-2: per-class weight limit). */
const dimensions = z
  .object({
    lengthMm: positiveInt,
    widthMm: positiveInt,
    heightMm: positiveInt,
    maxWeightG: positiveInt,
  })
  .strict();

/** Distance bands on route distance (PD-37): contiguous from 0 m, the last one open-ended. */
const distanceBands = z
  .array(
    z
      .object({ code: z.string().min(1), fromM: nonNegativeInt, toM: positiveInt.nullable() })
      .strict(),
  )
  .min(1)
  .superRefine((bands, ctx) => {
    bands.forEach((band, i) => {
      const expectedFrom = i === 0 ? 0 : bands[i - 1]?.toM;
      if (band.fromM !== expectedFrom) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'fromM'],
          message: 'bands must be contiguous from 0',
        });
      }
      const last = i === bands.length - 1;
      if (last !== (band.toM === null)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'toM'],
          message: 'only the last band is open-ended',
        });
      }
      if (band.toM !== null && band.toM <= band.fromM) {
        ctx.addIssue({ code: 'custom', path: [i, 'toM'], message: 'toM must exceed fromM' });
      }
    });
    if (new Set(bands.map((b) => b.code)).size !== bands.length) {
      ctx.addIssue({ code: 'custom', message: 'band codes must be unique' });
    }
  });

interface ConfigKeyDef<S extends z.ZodType> {
  readonly schema: S;
  readonly unit: ConfigUnit;
  readonly owner: ConfigOwner;
  readonly status: ConfigStatus;
  /** The PRD's proposed or confirmed value; absent when the PRD gives none (TBD). */
  readonly proposed?: z.infer<S>;
  /** TBD keys only: the alpha-draft value (Stage A); not accepted as a final value in Stage P. */
  readonly alphaDraft?: z.infer<S>;
  /** Derived from other keys, never stored (CFG-MIN-PAYMENT-HOLD, DEC-051). */
  readonly derived?: true;
}

/** Alpha-draft distance bands on route distance (product owner, 14 Dec 2026; shipments OP-9). */
const ALPHA_DISTANCE_BANDS = [
  { code: 'D0_100', fromM: 0, toM: 100_000 },
  { code: 'D100_250', fromM: 100_000, toM: 250_000 },
  { code: 'D250_500', fromM: 250_000, toM: 500_000 },
  { code: 'D500_PLUS', fromM: 500_000, toM: null },
];

/** Alpha-draft prices in paise, per size class in band order (product owner, 14 Dec 2026; L is car only). */
const ALPHA_PRICE_TABLE = (
  [
    ['S', [9900, 14_900, 19_900, 24_900]],
    ['M', [14_900, 19_900, 27_900, 34_900]],
    ['L', [19_900, 27_900, 37_900, 47_900]],
  ] as const
).flatMap(([sizeClass, prices]) =>
  prices.map((pricePaise, i) => ({
    sizeClass,
    band: ALPHA_DISTANCE_BANDS[i]?.code ?? '',
    pricePaise,
  })),
);

const key = <S extends z.ZodType>(
  def: Omit<ConfigKeyDef<S>, 'derived'>,
): Omit<ConfigKeyDef<S>, 'derived'> => def;
const derivedKey = (def: Pick<ConfigKeyDef<z.ZodNever>, 'unit' | 'owner' | 'status'>) =>
  ({ ...def, schema: z.never(), derived: true }) as const;

export const CONFIG = {
  // access — OTP, sessions, KYC, account lifecycle
  'CFG-OTP-TTL': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 5,
  }),
  'CFG-OTP-MAX-ATTEMPTS': key({
    schema: positiveInt,
    unit: 'COUNT',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 5,
  }),
  'CFG-OTP-RESEND-COOLDOWN': key({
    schema: positiveInt,
    unit: 'SECONDS',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 30,
  }),
  'CFG-OTP-RATE-LIMIT': key({
    schema: z.object({ max: positiveInt, windowMinutes: positiveInt }).strict(),
    unit: 'STRUCTURE',
    owner: 'access',
    status: 'PROPOSED',
    proposed: { max: 5, windowMinutes: 60 },
  }),
  'CFG-SESSION-IDLE': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 30,
  }),
  'CFG-SESSION-MAX': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 90,
  }),
  'CFG-STAFF-SESSION-IDLE': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 30,
  }),
  'CFG-MIN-AGE': key({
    schema: positiveInt,
    unit: 'YEARS',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 18,
  }),
  'CFG-KYC-MAX-RETRIES': key({
    schema: nonNegativeInt,
    unit: 'COUNT',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 3,
  }),
  'CFG-KYC-REVIEW-SLA': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 24,
  }),
  'CFG-RECYCLED-NUMBER-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'access',
    status: 'CONFIRMED',
    proposed: 90,
  }),
  'CFG-DELETION-GRACE-DAYS': key({
    schema: nonNegativeInt,
    unit: 'DAYS',
    owner: 'access',
    status: 'PROPOSED',
    proposed: 15,
  }),

  // money — payments, payouts, dues, ledger
  'CFG-PAYOUT-HOLD-AFTER-PHONE-CHANGE': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 72,
  }),
  'CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 72,
  }),
  'CFG-PAY-WINDOW': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 15,
  }),
  'CFG-PAY-WINDOW-MAX-EXTENSION': key({
    schema: nonNegativeInt,
    unit: 'MINUTES',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 10,
  }),
  // Derived, not stored: CFG-PAY-WINDOW + CFG-BOOKING-CUTOFF online, CFG-BOOKING-CUTOFF for cash (DEC-051).
  'CFG-MIN-PAYMENT-HOLD': derivedKey({ unit: 'MINUTES', owner: 'money', status: 'CONFIRMED' }),
  'CFG-PAY-POLL-INTERVAL': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 2,
  }),
  'CFG-PAY-EXPIRY-MAX-DEFER': key({
    schema: nonNegativeInt,
    unit: 'MINUTES',
    owner: 'money',
    status: 'CONFIRMED',
    proposed: 15,
  }),
  'CFG-UNKNOWN-MONEY-ALERT-MINUTES': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 60,
  }),
  'CFG-SETTLEMENT-TOLERANCE-DAYS': key({
    schema: nonNegativeInt,
    unit: 'DAYS',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 3,
  }),
  'CFG-REFUND-RETRIES': key({
    schema: nonNegativeInt,
    unit: 'COUNT',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 3,
  }),
  'CFG-REFUND-2P-LIMIT': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 100_000,
  }),
  'CFG-DUES-THROTTLE': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'money',
    status: 'CONFIRMED',
    proposed: 50_000,
  }),
  'CFG-DUES-BLOCK': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'money',
    status: 'CONFIRMED',
    proposed: 100_000,
  }),
  'CFG-DUES-MAX-AGE-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'money',
    status: 'CONFIRMED',
    proposed: 30,
  }),
  'CFG-SENDER-DUES-WRITEOFF-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 180,
  }),
  'CFG-WRITEOFF-AFTER-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 90,
  }),
  // Money spec §10.3, OP-7 (P5-07): how long a dues payment link stays payable [PROPOSED].
  'CFG-DUES-LINK-TTL': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'money',
    status: 'PROPOSED',
    proposed: 24,
  }),
  'CFG-TDS-ENABLED': key({
    schema: z.boolean(),
    unit: 'BOOLEAN',
    owner: 'money',
    status: 'PROPOSED',
    proposed: false,
  }),
  'CFG-PAYOUT-RUN-SCHEDULE': key({
    schema: z
      .object({
        frequency: z.literal('DAILY'),
        timeIst: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      })
      .strict(),
    unit: 'STRUCTURE',
    owner: 'money',
    status: 'TBD', // frequency CONFIRMED (PD-09); time of day TBD
  }),

  // network — trips, modes, capacity
  'CFG-MODE-SIZE-CLASSES': key({
    schema: z
      .object({
        TRAIN: z.array(sizeClass).min(1),
        BUS: z.array(sizeClass).min(1),
        CAR: z.array(sizeClass).min(1),
      })
      .strict(),
    unit: 'STRUCTURE',
    owner: 'network',
    status: 'PROPOSED',
    proposed: { TRAIN: ['S', 'M'], BUS: ['S', 'M'], CAR: ['S', 'M', 'L'] },
  }),
  'CFG-MODE-WEIGHT-CAP': key({
    schema: z.object({ TRAIN: positiveInt, BUS: positiveInt, CAR: positiveInt }).strict(),
    unit: 'STRUCTURE', // grams per mode
    owner: 'network',
    status: 'TBD',
    alphaDraft: { TRAIN: 15_000, BUS: 15_000, CAR: 30_000 }, // network OP-22
  }),
  'CFG-TRIP-MIN-LEAD': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'network',
    status: 'PROPOSED',
    proposed: 3,
  }),
  'CFG-SHORT-HALT-WARN-MINUTES': key({
    schema: nonNegativeInt,
    unit: 'MINUTES',
    owner: 'network',
    status: 'PROPOSED',
    proposed: 5,
  }),
  'CFG-TRIP-OVERDUE-GRACE': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'network',
    status: 'PROPOSED',
    proposed: 2,
  }),
  'CFG-SEAT-REVEAL-LEAD': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'network',
    status: 'PROPOSED',
    proposed: 2,
  }),

  // shipments — parcels and pricing
  'CFG-DRAFT-RETENTION-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'shipments',
    status: 'PROPOSED',
    proposed: 30,
  }),
  'CFG-SIZE-DIMENSIONS': key({
    schema: z.object({ S: dimensions, M: dimensions, L: dimensions }).strict(),
    unit: 'STRUCTURE', // millimetres and grams per size class
    owner: 'shipments',
    status: 'TBD',
    alphaDraft: {
      S: { lengthMm: 300, widthMm: 200, heightMm: 100, maxWeightG: 2000 },
      M: { lengthMm: 450, widthMm: 350, heightMm: 200, maxWeightG: 7000 },
      L: { lengthMm: 600, widthMm: 450, heightMm: 300, maxWeightG: 15_000 },
    },
  }),
  'CFG-DECLARED-VALUE-CAP': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'shipments',
    status: 'CONFIRMED',
    proposed: 500_000,
  }),
  'CFG-DISTANCE-BANDS': key({
    schema: distanceBands,
    unit: 'STRUCTURE',
    owner: 'shipments',
    status: 'TBD',
    alphaDraft: ALPHA_DISTANCE_BANDS,
  }),
  PRICE_TABLE: key({
    schema: z
      .array(z.object({ sizeClass, band: z.string().min(1), pricePaise: positiveInt }).strict())
      .min(1),
    unit: 'STRUCTURE', // price per size class × distance band, in paise
    owner: 'shipments',
    status: 'TBD',
    alphaDraft: ALPHA_PRICE_TABLE,
  }),
  'CFG-QUOTE-TTL': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'shipments',
    status: 'PROPOSED',
    proposed: 30,
  }),
  'CFG-COMMISSION-PCT': key({
    schema: basisPoints,
    unit: 'BASIS_POINTS',
    owner: 'shipments',
    status: 'CONFIRMED',
    proposed: 1500,
  }),
  'CFG-MIN-COMMISSION': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'shipments',
    status: 'TBD',
    alphaDraft: 1500,
  }),
  'CFG-GST-RATE': key({
    schema: basisPoints,
    unit: 'BASIS_POINTS',
    owner: 'shipments',
    status: 'PROPOSED',
    proposed: 1800,
  }),
  'CFG-MIN-TRAVELER-EARNING': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'shipments',
    status: 'TBD',
    alphaDraft: 5000,
  }),

  // marketplace — requests, offers, bookings, cancellations, reputation
  'CFG-MAX-CONCURRENT-REQUESTS': key({
    schema: positiveInt,
    unit: 'COUNT',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 3,
  }),
  'CFG-REQUEST-TTL': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 6,
  }),
  'CFG-OFFER-TTL': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 6,
  }),
  'CFG-MAX-OPEN-OFFERS-PER-PARCEL': key({
    schema: positiveInt,
    unit: 'COUNT',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 5,
  }),
  'CFG-MATCH-ALERT-MAX-PER-DAY': key({
    schema: nonNegativeInt,
    unit: 'COUNT',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 5,
  }),
  'CFG-BOOKING-CUTOFF': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 2,
  }),
  'CFG-SENDER-LATE-CANCEL-HOURS': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 6,
  }),
  'CFG-SENDER-CANCEL-FEE': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'marketplace',
    status: 'TBD',
  }),
  'CFG-SENDER-LATE-REFUND-PCT': key({
    schema: basisPoints,
    unit: 'BASIS_POINTS',
    owner: 'marketplace',
    status: 'TBD',
  }),
  'CFG-TRAVELER-COMP-SHARE': key({
    schema: basisPoints,
    unit: 'BASIS_POINTS',
    owner: 'marketplace',
    status: 'TBD',
  }),
  'CFG-CASH-DISPUTE-MINUTES': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 30,
  }),
  'CFG-MISSED-CHOICE-WINDOW': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 1,
  }),
  'CFG-FINAL-DEST-COLLECTION-HOURS': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'marketplace',
    status: 'CONFIRMED',
    proposed: 12,
  }),
  'CFG-RETURN-PLAN-RESPONSE-HOURS': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 6,
  }),
  'CFG-MISSED-HANDOVER-FEE': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'marketplace',
    status: 'TBD',
  }),
  'CFG-MISSED-FEE-TRAVELER-SHARE': key({
    schema: basisPoints,
    unit: 'BASIS_POINTS',
    owner: 'marketplace',
    status: 'TBD',
  }),
  'CFG-ABANDON-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'marketplace',
    status: 'TBD',
  }),
  'CFG-RATING-WINDOW-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 7,
  }),
  'CFG-RELIABILITY-SUSPEND-THRESHOLD': key({
    schema: positiveInt,
    unit: 'COUNT',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 3,
  }),
  'CFG-RELIABILITY-WINDOW-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'marketplace',
    status: 'PROPOSED',
    proposed: 90,
  }),
  'CFG-TRAVELER-CUSTODY-VALUE-CAP': key({
    // Structure CONFIRMED (PD-10): a cap that rises with completed deliveries; values TBD.
    schema: z
      .array(z.object({ minCompletedDeliveries: nonNegativeInt, capPaise: paise }).strict())
      .min(1)
      .refine(
        (tiers) => tiers[0]?.minCompletedDeliveries === 0,
        'the first tier starts at 0 deliveries',
      )
      .refine(
        (tiers) =>
          tiers.every(
            (t, i) =>
              i === 0 || t.minCompletedDeliveries > (tiers[i - 1]?.minCompletedDeliveries ?? 0),
          ),
        'tiers must be in increasing order of deliveries',
      ),
    unit: 'STRUCTURE',
    owner: 'marketplace',
    status: 'TBD',
    // marketplace OP-1 (product owner, 28 Dec 2026): ₹5,000 for 0–4 completed deliveries as traveler, ₹10,000 for
    // 5–19, ₹20,000 for 20 or more
    alphaDraft: [
      { minCompletedDeliveries: 0, capPaise: 500_000 },
      { minCompletedDeliveries: 5, capPaise: 1_000_000 },
      { minCompletedDeliveries: 20, capPaise: 2_000_000 },
    ],
  }),

  // custody — handovers, codes, evidence
  'CFG-DELIVERY-OVERDUE-GRACE': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 2,
  }),
  'CFG-PACKING-MAX-GAP-MINUTES': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 15,
  }),
  'CFG-PHOTO-MAX-KB': key({
    schema: positiveInt,
    unit: 'KILOBYTES',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 800,
  }),
  'CFG-UPLOAD-RETRY-MINUTES': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'custody',
    status: 'CONFIRMED',
    proposed: 10,
  }),
  'CFG-HANDOVER-CODE-MAX-ATTEMPTS': key({
    schema: positiveInt,
    unit: 'COUNT',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 5,
  }),
  'CFG-CODE-REGEN-MAX': key({
    schema: nonNegativeInt,
    unit: 'COUNT',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 3,
  }),
  'CFG-OPS-CODE-TTL-MINUTES': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 30,
  }),
  'CFG-DELIVERY-EARLY-TOLERANCE': key({
    schema: nonNegativeInt,
    unit: 'MINUTES',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 60,
  }),
  'CFG-RECIPIENT-LINK-TTL': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 7,
  }),
  'CFG-HANDOVER-SYNC-MINUTES': key({
    schema: positiveInt,
    unit: 'MINUTES',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 30,
  }),
  'CFG-EVIDENCE-RETENTION-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'custody',
    status: 'PROPOSED',
    proposed: 180,
  }),

  // trust — disputes and claims
  'CFG-DISPUTE-WINDOW': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'trust',
    status: 'PROPOSED',
    proposed: 48,
  }),
  'CFG-LOST-CLAIM-GRACE': key({
    schema: nonNegativeInt,
    unit: 'HOURS',
    owner: 'trust',
    status: 'PROPOSED',
    proposed: 24,
  }),
  'CFG-PAIR-CLAIM-WINDOW-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'trust',
    status: 'PROPOSED',
    proposed: 90,
  }),
  'CFG-TRAVELER-CLAIM-TOTAL': key({
    schema: paise,
    unit: 'PAISE',
    owner: 'trust',
    status: 'PROPOSED',
    proposed: 500_000,
  }),
  'CFG-DISPUTE-SLA-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'trust',
    status: 'PROPOSED',
    proposed: 5,
  }),
  'CFG-APPEAL-WINDOW-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'trust',
    status: 'PROPOSED',
    proposed: 7,
  }),

  // comms
  'CFG-MASKED-CALL-WINDOW-HOURS': key({
    schema: positiveInt,
    unit: 'HOURS',
    owner: 'comms',
    status: 'PROPOSED',
    proposed: 24,
  }),
  'CFG-NOTIF-RETRIES': key({
    schema: nonNegativeInt,
    unit: 'COUNT',
    owner: 'comms',
    status: 'PROPOSED',
    proposed: 3,
  }),

  // backoffice — privacy
  'CFG-PRIVACY-REQUEST-SLA-DAYS': key({
    schema: positiveInt,
    unit: 'DAYS',
    owner: 'backoffice',
    status: 'TBD',
  }),
} as const;

export type ConfigKey = keyof typeof CONFIG;
/** Keys that hold a stored value (every key except the derived ones). */
export type StoredConfigKey = {
  [K in ConfigKey]: (typeof CONFIG)[K] extends { readonly derived: true } ? never : K;
}[ConfigKey];
export type ConfigValue<K extends ConfigKey> = z.infer<(typeof CONFIG)[K]['schema']>;

/** Keys the Stage P startup check requires by name (architecture §12), in addition to every TBD key. */
export const PILOT_REQUIRED_CONFIG = [
  'PRICE_TABLE',
  'CFG-DISTANCE-BANDS',
  'CFG-MIN-COMMISSION',
  'CFG-SIZE-DIMENSIONS',
  'CFG-MODE-WEIGHT-CAP',
  'CFG-TRAVELER-CUSTODY-VALUE-CAP',
  'CFG-SENDER-CANCEL-FEE',
  'CFG-SENDER-LATE-REFUND-PCT',
  'CFG-TRAVELER-COMP-SHARE',
  'CFG-MISSED-HANDOVER-FEE',
  'CFG-MISSED-FEE-TRAVELER-SHARE',
  'CFG-ABANDON-DAYS',
  'CFG-MIN-TRAVELER-EARNING',
  'CFG-PRIVACY-REQUEST-SLA-DAYS',
  'CFG-TRAVELER-CLAIM-TOTAL',
] as const satisfies readonly StoredConfigKey[];

export const CONFIG_KEYS = Object.keys(CONFIG) as ConfigKey[];

export function isConfigKey(value: string): value is ConfigKey {
  return Object.hasOwn(CONFIG, value);
}

export function isStoredConfigKey(value: string): value is StoredConfigKey {
  return isConfigKey(value) && !('derived' in CONFIG[value]);
}

/** Every key that must have a stored value before Stage P (platform spec §6.2). */
export function pilotRequiredConfigKeys(): StoredConfigKey[] {
  const required = new Set<string>(PILOT_REQUIRED_CONFIG);
  return CONFIG_KEYS.filter(isStoredConfigKey).filter(
    (k) => required.has(k) || CONFIG[k].status === 'TBD',
  );
}

/** JSON with object keys sorted, so equal values compare equal whatever the key order. */
export function canonicalConfigJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalConfigJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalConfigJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Keys that carry an alpha-draft value (shipments OP-9, network OP-22). */
export function alphaDraftConfigKeys(): StoredConfigKey[] {
  return CONFIG_KEYS.filter(isStoredConfigKey).filter((k) => 'alphaDraft' in CONFIG[k]);
}

/** True when `value` is the key's alpha-draft value (Stage P does not accept it as final). */
export function isAlphaDraftValue(k: StoredConfigKey, value: unknown): boolean {
  const def = CONFIG[k];
  return 'alphaDraft' in def && canonicalConfigJson(def.alphaDraft) === canonicalConfigJson(value);
}

/** Parses a stored value with its key's schema; throws a ZodError naming the field, never the value. */
export function parseConfigValue<K extends StoredConfigKey>(k: K, value: unknown): ConfigValue<K> {
  return CONFIG[k].schema.parse(value) as ConfigValue<K>;
}
