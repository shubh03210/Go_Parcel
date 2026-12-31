// Orphan checks of money's FK-less references (money spec §2.3; schema §9.2; platform spec §5.7): rows naming a
// booking, a pending approval or (from P6-01, custody spec §2.2) a delivery that does not exist. The kernel's `platform.orphan-check` runs them read-only.
import type { OrphanCheck } from '../../../platform/maintenance/index.js';

const bookingCheck = (name: string, table: string): OrphanCheck => ({
  name,
  sql: `SELECT t.id FROM app.${table} t
         WHERE t.booking_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM app.bkg_booking b WHERE b.id = t.booking_id)`,
});

export const MONEY_ORPHAN_CHECKS: readonly OrphanCheck[] = [
  bookingCheck('money.attempt-booking', 'pay_payment_attempt'),
  bookingCheck('money.refund-booking', 'pay_refund'),
  bookingCheck('money.payable-booking', 'pay_payable_item'),
  bookingCheck('money.release-booking', 'pay_release_instruction'),
  bookingCheck('money.recon-booking', 'pay_reconciliation_item'),
  {
    name: 'money.refund-approval',
    sql: `SELECT r.id FROM app.pay_refund r
           WHERE r.approval_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM app.adm_pending_approval a WHERE a.id = r.approval_id)`,
  },
  {
    name: 'money.cash-delivery',
    sql: `SELECT c.id FROM app.pay_cash_confirmation c
           WHERE NOT EXISTS (SELECT 1 FROM app.cur_delivery d WHERE d.id = c.delivery_id)`,
  },
];
