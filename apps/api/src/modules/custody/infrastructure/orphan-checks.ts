// Orphan check of custody's FK-less reference (custody spec §2.2; schema §9.2; platform spec §5.7): a delivery whose
// booking does not exist. The kernel's `platform.orphan-check` runs it read-only.
import type { OrphanCheck } from '../../../platform/maintenance/index.js';

export const CUSTODY_ORPHAN_CHECKS: readonly OrphanCheck[] = [
  {
    name: 'custody.delivery-booking',
    sql: `SELECT d.id FROM app.cur_delivery d
           WHERE NOT EXISTS (SELECT 1 FROM app.bkg_booking b WHERE b.id = d.booking_id)`,
  },
];
