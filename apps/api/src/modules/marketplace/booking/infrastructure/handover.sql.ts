// Marketplace statements of the handover use cases (custody spec §6; P6-03). The account check reads access's read
// views `idn_v_user_status` and `kyc_v_kyc_status` (arch §8.1; access spec §10, custody OP-4), as matching does.
import type { UserStatus } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

/** PD-26 / OP-4 facts of one party: status, open restriction reasons, when `DUES` opened, KYC status. */
export const partyAccountFacts = defineSql<
  [string],
  {
    status: UserStatus;
    open_reasons: string[];
    dues_restricted_since: Date | null;
    kyc_status: string | null;
  }
>(`
  SELECT u.status, u.open_reasons, u.dues_restricted_since, k.kyc_status
    FROM app.idn_v_user_status u
    LEFT JOIN app.kyc_v_kyc_status k ON k.user_id = u.user_id
   WHERE u.user_id = $1::uuid`);

/**
 * §6.3 step 4 (HAND-006 AC 3): the dispute window from the server verification time, set once. $1 booking,
 * $2 dispute_window_ends_at, $3 now.
 */
export const startDisputeWindow = defineSql<[string, Date, Date], { id: string }>(`
  UPDATE app.bkg_booking
     SET dispute_window_ends_at = $2::timestamptz, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'IN_FULFILMENT' AND dispute_window_ends_at IS NULL
  RETURNING id::text`);

/** §6.4: the return plan done when the return code is verified. $1 booking, $2 now. */
export const returnPlanDone = defineSql<[string, Date]>(`
  UPDATE app.bkg_booking
     SET return_plan_status = 'DONE', updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND return_plan_status IS DISTINCT FROM 'DONE'`);
