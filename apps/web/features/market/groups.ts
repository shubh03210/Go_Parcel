// The parts of the marketplace copy (`market`) that the booking cards on the parcel and trip pages use (P4-09), so
// those pages do not receive the whole group (TRD §4.2, TD-13).
export const BOOKING_CARD_GROUPS = [
  'market.section',
  'market.bookingStatus',
  'market.routeName',
  'market.asSender',
  'market.asTraveler',
  'market.youEarn',
  'market.showMore',
  'market.detail.nameUnknown',
  'market.detail.senderUnknown',
] as const;
