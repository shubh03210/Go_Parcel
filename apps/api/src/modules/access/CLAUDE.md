# Module `access` (identity, sessions, staff, profile, consents, KYC, restrictions)

- Spec: `docs/approved/modules/access.md`. Tables: `usr_*`, `idn_*`, `kyc_*`, `adm_*`. Views `idn_v_user_status`, `kyc_v_kyc_status`.
- Folders: `application/` (use cases), `http/` (user + admin auth routes), `infrastructure/` (SQL, adapters), `contracts/`.
- Offers (`contracts/index.ts`): `AccountStatusGuard`, `ServesAccountStatus`, `AccessOtp`, `AccessSessions`, `AccessProfiles` (incl. `PublicIdentity`, notification contact/preferences), `AccessKyc`, `AccessAccounts` (restrict/suspend), `AccessKycReview`, `AccessRematch` (P5-08: `AccessOtp.takeVerifyLimit`, `AccessRematch.submitForOwner`, `AccessAccounts.markBeneficiaryChanged` for money beneficiaries).
- Stage A stub routes (alpha only, OP-16): `POST /kyc/sessions/{id}/stub-result`, `POST /auth/recovery/selfie/stub-result`, and (P5-10) `POST /kyc/rematch/{id}/stub-result` for the payout-account selfie panel (own open `BENEFICIARY_REMATCH` attempt → `{ providerSessionRef }`; tested in `test/money/beneficiaries.test.ts`).
- Tests: `apps/api/test/access/` (`sessions`, `otp`, `staff`, `kyc`, `restrictions`, `security`, …).
- Gotchas: equal timing for known and unknown phone numbers on OTP routes; refresh-token reuse revokes the family; staff reasons are fixed codes, never free text; the route guard answers SUSPENDED before use cases run unless a route opts in (`ServesAccountStatus`).

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.
