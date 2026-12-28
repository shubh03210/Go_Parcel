// Shipments module value lists (parcels, declarations, pricing): Database Schema §7.2; docs/approved/modules/
// shipments.md §2, §3, §4. Each list is exactly a CHECK constraint in the P3-01 migration; the database test
// compares them. Size classes are SIZE_CLASSES in config.ts.

/** `shp_shipment.status` (schema §7.2; architecture §7.1; shipments spec §3). */
export const SHIPMENT_STATUSES = [
  'DRAFT',
  'OPEN',
  'LOCKED',
  'IN_DELIVERY',
  'CLOSED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

/**
 * Shipment states in which the recipient's contact must be on file (shipments spec §2.1 OP-1, OP-4): the live
 * states. CLOSED and EXPIRED parcels keep their other fields but may have the contact anonymised (schema §10).
 */
export const SHIPMENT_CONTACT_REQUIRED_STATUSES = [
  'OPEN',
  'LOCKED',
  'IN_DELIVERY',
] as const satisfies readonly ShipmentStatus[];

/** `shp_shipment.payment_method`, `prc_quote.payment_method` (schema §7.2; SHIP-001). */
export const PAYMENT_METHODS = ['ONLINE', 'CASH_PICKUP', 'COD'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** `shp_sensitive_access.kind` (schema §7.2; architecture §8.13). */
export const SHIPMENT_SENSITIVE_ACCESS_KINDS = [
  'RECIPIENT_CONTACT_DECRYPT',
  'STAFF_REVEAL',
] as const;
export type ShipmentSensitiveAccessKind = (typeof SHIPMENT_SENSITIVE_ACCESS_KINDS)[number];

/** `shp_sensitive_access.field` (schema §7.2). */
export const SHIPMENT_SENSITIVE_FIELDS = ['recipient_phone', 'recipient_name'] as const;
export type ShipmentSensitiveField = (typeof SHIPMENT_SENSITIVE_FIELDS)[number];

/** `shp_category.code` format (shipments spec §2.1). */
export const CATEGORY_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,39}$/;

/** Parcel description length after trimming (schema §7.2 "5–200"; shipments spec §4.1). */
export const DESCRIPTION_LENGTH = { min: 5, max: 200 } as const;

/**
 * Declared-value bounds the database enforces (schema §7.2 CHECK): ₹1 … ₹5,000. The business cap is the config
 * key `CFG-DECLARED-VALUE-CAP` and may be lower (shipments spec OP-3).
 */
export const DECLARED_VALUE_PAISE = { min: 100, max: 500_000 } as const;

/**
 * Causes written on `shp_state_event` (shipments spec §2.4). `UNPUBLISHED:<restriction>`, `UNLOCKED:<cause>` and
 * `CLOSED:<outcome>` carry a suffix; deleted never-published drafts leave no event (§7).
 */
export const SHIPMENT_STATE_CAUSES = [
  'CREATED',
  'PUBLISHED',
  'WITHDRAWN',
  'UNPUBLISHED',
  'CANCELLED',
  'EXPIRED',
  'LOCKED',
  'UNLOCKED',
  'PICKED_UP',
  'CLOSED',
  'REOPENED',
] as const;
export type ShipmentStateCause = (typeof SHIPMENT_STATE_CAUSES)[number];

/**
 * Versions of the sender's declaration text (SHIP-002; shipments spec §5.1), oldest first. A publish must carry the
 * last one; a new text is added here by a reviewed pull request (like `LEGAL_DOCUMENTS`).
 */
export const DECLARATION_TEXT_VERSIONS = ['2026-12-28'] as const;
export const CURRENT_DECLARATION_TEXT_VERSION = DECLARATION_TEXT_VERSIONS.at(-1) ?? '';

/** Recipient name length after trimming (SHIP-001; shipments spec §4.1). */
export const RECIPIENT_NAME_LENGTH = { min: 2, max: 60 } as const;

/** Name typed under the declaration, after trimming (SHIP-002; shipments spec §5.1, OP-6: not matched to KYC). */
export const TYPED_NAME_LENGTH = { min: 2, max: 80 } as const;

/**
 * Minimum time between publish and the end of the delivery window (shipments spec §5.2, OP-15) [PROPOSED 0]: the
 * window only has to end in the future.
 */
export const PUBLISH_MIN_WINDOW_MINUTES = 0;

/**
 * Field rules of the parcel form (shipments spec §4.1, §5.1, §5.2) — the `reason` of a `VALIDATION_FAILED` issue
 * the use cases add on top of the request schema's own issues.
 */
export const SHIPMENT_FIELD_ISSUES = [
  'required',
  'unknown',
  'inactive',
  'same_city',
  'prohibited',
  'above_class_limit',
  'window_order',
  'window_past',
  'consent_required',
  'above_cap',
  'missing',
  'not_accepted',
  'old_version',
  'name_length',
] as const;
export type ShipmentFieldIssue = (typeof SHIPMENT_FIELD_ISSUES)[number];

// --- Pricing (shipments spec §8; PRICE-001 … PRICE-003; arch §8.4; Plan P3-07) ---------------------------------

/** Cash methods (`CASH_PICKUP`, `COD`) round the price up to a multiple of ₹10 (PRICE-001; shipments spec §8.1). */
export const CASH_ROUNDING_PAISE = 1000;

/** Payment methods whose price is rounded up to `CASH_ROUNDING_PAISE` (PRICE-001). */
export const CASH_PAYMENT_METHODS = [
  'CASH_PICKUP',
  'COD',
] as const satisfies readonly PaymentMethod[];

/** Why the pure price function gives no price (shipments spec §8.1, §15). */
export const UNPRICED_REASONS = ['OUT_OF_BANDS', 'NO_PRICE'] as const;
export type UnpricedReason = (typeof UNPRICED_REASONS)[number];

/** `reason` of an unavailable draft estimate (shipments spec §8.4, §15; OP-9, OP-17). */
export const ESTIMATE_UNAVAILABLE_REASONS = ['INCOMPLETE', 'NO_CITY_PAIR', 'NOT_PRICED'] as const;
export type EstimateUnavailableReason = (typeof ESTIMATE_UNAVAILABLE_REASONS)[number];

/**
 * The safe `reason` of `QUOTE_UNAVAILABLE` (shipments spec §8.3, §10): the price function's reasons, `NOT_PRICED`
 * while the pricing config has no value (OP-9), and `BELOW_MIN_EARNING` when the traveler would earn less than
 * `CFG-MIN-TRAVELER-EARNING` (PRICE-002).
 */
export const QUOTE_UNAVAILABLE_REASONS = [
  ...UNPRICED_REASONS,
  'NOT_PRICED',
  'BELOW_MIN_EARNING',
] as const;
export type QuoteUnavailableReason = (typeof QUOTE_UNAVAILABLE_REASONS)[number];

/**
 * The config keys a price depends on, in the order of `prc_quote.config_version`
 * (`PRICE_TABLE@<v>;CFG-DISTANCE-BANDS@<v>;…`; shipments spec §8.5, OP-12). The first two are projected into
 * `prc_price_table` / `prc_distance_band` by `shipments.sync-price-config` (OP-10), whose rows carry the first two
 * parts as their own `config_version`.
 */
export const PRICE_TABLE_CONFIG_KEYS = ['PRICE_TABLE', 'CFG-DISTANCE-BANDS'] as const;
export const PRICE_RULE_CONFIG_KEYS = [
  'CFG-COMMISSION-PCT',
  'CFG-MIN-COMMISSION',
  'CFG-GST-RATE',
  'CFG-MIN-TRAVELER-EARNING',
] as const;
