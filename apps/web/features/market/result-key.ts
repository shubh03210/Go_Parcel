// A match result's key in a URL (marketplace spec §4.4, OP-18): `<id>.<pickupStopId>.<deliveryStopId>`, lower-case
// UUIDs (the contracts' RESULT_KEY_PATTERN; kept here so the pages do not load the whole contracts package).
const U = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const RESULT_KEY = new RegExp(`^${U}\\.${U}\\.${U}$`);
