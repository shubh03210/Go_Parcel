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
