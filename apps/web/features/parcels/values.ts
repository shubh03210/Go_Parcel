// The parcel form's values (shipments spec §4.1; SHIP-001; App Flow §5.1) and their mapping to the draft request.
// A field is sent when it is valid, sent as null when emptied, and left out while it is half-typed, so autosave
// never stores an invalid value and never fails on one.
import type { Schemas } from '../auth/client';
import { isIndianMobile, nationalDigits, toE164 } from '../auth/phone';
import { istToIso, isoToIst } from '../data/format';

type Shipment = Schemas['Shipment'];
type Draft = Schemas['ShipmentDraftRequest'];
export type SizeClass = NonNullable<Shipment['sizeClass']>;
export type PaymentMethod = NonNullable<Shipment['paymentMethod']>;
export type SizeInfo = Schemas['ShipmentSizeClass'];

export interface Values {
  origin: string;
  destination: string;
  size: SizeClass | '';
  weightKg: string;
  category: string;
  description: string;
  valueRupees: string;
  fragile: boolean;
  windowStart: string;
  windowEnd: string;
  toSelf: boolean;
  recipientName: string;
  recipientPhone: string;
  consent: boolean;
  payment: PaymentMethod | '';
}

export type Field = keyof Values;
export type Errors = Partial<Record<Field, string>>;

export const EMPTY: Values = {
  origin: '',
  destination: '',
  size: '',
  weightKg: '',
  category: '',
  description: '',
  valueRupees: '',
  fragile: false,
  windowStart: '',
  windowEnd: '',
  toSelf: false,
  recipientName: '',
  recipientPhone: '',
  consent: false,
  payment: '',
};

export function valuesOf(s: Shipment, withWindow = true): Values {
  return {
    origin: s.originCityId ?? '',
    destination: s.destinationCityId ?? '',
    size: s.sizeClass ?? '',
    weightKg: s.weightG === null ? '' : String(s.weightG / 1000),
    category: s.categoryId ?? '',
    description: s.description ?? '',
    valueRupees: s.declaredValuePaise === null ? '' : String(s.declaredValuePaise / 100),
    fragile: s.fragile,
    windowStart: withWindow ? isoToIst(s.windowStart) : '',
    windowEnd: withWindow ? isoToIst(s.windowEnd) : '',
    toSelf: s.recipient.isSender,
    recipientName: s.recipient.name ?? '',
    recipientPhone: s.recipient.phone === null ? '' : nationalDigits(s.recipient.phone),
    consent: s.recipient.isSender || s.recipient.consent,
    payment: s.paymentMethod ?? '',
  };
}

const trimmed = (v: string): string => v.trim();
const nameOk = (v: string): boolean => trimmed(v).length >= 2 && trimmed(v).length <= 60;
const descriptionOk = (v: string): boolean => trimmed(v).length >= 5 && trimmed(v).length <= 200;
const grams = (kg: string): number => Math.round(Number(kg) * 1000);
const weightOk = (kg: string): boolean => kg !== '' && Number.isFinite(Number(kg)) && grams(kg) > 0;
const rupeesOk = (v: string): boolean => /^\d{1,7}$/.test(v) && Number(v) >= 1;

/** The draft request for autosave: valid fields, null for emptied ones, half-typed ones left out. */
export function draftOf(v: Values): Draft {
  const body: Draft = { fragile: v.fragile };
  body.originCityId = v.origin === '' ? null : v.origin;
  body.destinationCityId = v.destination === '' ? null : v.destination;
  body.sizeClass = v.size === '' ? null : v.size;
  body.categoryId = v.category === '' ? null : v.category;
  body.paymentMethod = v.payment === '' ? null : v.payment;
  if (v.weightKg === '') body.weightG = null;
  else if (weightOk(v.weightKg)) body.weightG = grams(v.weightKg);
  if (v.description.trim() === '') body.description = null;
  else if (descriptionOk(v.description)) body.description = trimmed(v.description);
  if (v.valueRupees === '') body.declaredValuePaise = null;
  else if (rupeesOk(v.valueRupees)) body.declaredValuePaise = Number(v.valueRupees) * 100;
  const start = istToIso(v.windowStart);
  const end = istToIso(v.windowEnd);
  if (v.windowStart === '') body.windowStart = null;
  else if (start !== undefined) body.windowStart = start;
  if (v.windowEnd === '') body.windowEnd = null;
  else if (end !== undefined) body.windowEnd = end;
  if (v.toSelf) body.recipient = { isSender: true };
  else {
    const digits = nationalDigits(v.recipientPhone);
    body.recipient = {
      isSender: false,
      consent: v.consent,
      ...(nameOk(v.recipientName) ? { name: trimmed(v.recipientName) } : {}),
      ...(isIndianMobile(digits) ? { phone: toE164(digits) } : {}),
    };
  }
  return body;
}

/** Every rule of shipments spec §4.1 and §5.2, for **Continue** (the publish completeness check). */
export function validate(
  v: Values,
  sizes: readonly SizeInfo[],
  now: number,
): Partial<Record<Field, string>> {
  const e: Partial<Record<Field, string>> = {};
  if (v.origin === '') e.origin = 'required';
  if (v.destination === '') e.destination = 'required';
  else if (v.destination === v.origin) e.destination = 'sameCity';
  if (v.size === '') e.size = 'required';
  if (!weightOk(v.weightKg)) e.weightKg = 'weight';
  else {
    const max = sizes.find((s) => s.sizeClass === v.size)?.maxWeightG;
    if (max !== undefined && grams(v.weightKg) > max) e.weightKg = 'weightAboveClass';
  }
  if (v.category === '') e.category = 'required';
  if (!descriptionOk(v.description)) e.description = 'description';
  if (!rupeesOk(v.valueRupees)) e.valueRupees = 'value';
  const start = istToIso(v.windowStart);
  const end = istToIso(v.windowEnd);
  if (start === undefined) e.windowStart = 'required';
  if (end === undefined) e.windowEnd = 'required';
  else if (start !== undefined && end <= start) e.windowEnd = 'windowOrder';
  else if (Date.parse(end) <= now) e.windowEnd = 'windowPast';
  if (!v.toSelf) {
    if (!nameOk(v.recipientName)) e.recipientName = 'recipientName';
    if (!isIndianMobile(nationalDigits(v.recipientPhone))) e.recipientPhone = 'phone';
    if (!v.consent) e.consent = 'consent';
  }
  if (v.payment === '') e.payment = 'required';
  return e;
}

/** VALIDATION_FAILED paths of the draft request → form fields. */
export const FIELD_OF_PATH: Readonly<Record<string, Field>> = {
  originCityId: 'origin',
  destinationCityId: 'destination',
  sizeClass: 'size',
  weightG: 'weightKg',
  categoryId: 'category',
  description: 'description',
  declaredValuePaise: 'valueRupees',
  windowStart: 'windowStart',
  windowEnd: 'windowEnd',
  'recipient.name': 'recipientName',
  'recipient.phone': 'recipientPhone',
  'recipient.consent': 'consent',
  recipient: 'recipientName',
  paymentMethod: 'payment',
};
