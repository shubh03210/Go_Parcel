// Phase 2 traceability (Plan P2-12): every test id that the approved module specifications map to a P2-12 item,
// to AUTH-001 … AUTH-005 or to the P2-08a restriction model must appear in at least one test file (in the test
// name or a comment), so `grep T-xxx-nn` finds its test. Reads the requirement-to-test tables of access spec §17,
// comms spec §14 and platform spec §14 (messaging). Later phases add their own patterns here: P3-02 adds the
// ROUTE-001 row of network spec §17 (T-NET-08, seeds); P3-03 adds the train-data, route-distance, train-status,
// provider-timeout and stage-guard rows (T-NET-01 … T-NET-07, T-NET-11, T-NET-12); P3-04 adds the trip rows
// (TRIP-001 … TRIP-006, AUTH-005 AC 2 and arch §10.2: T-TRP-01 … T-TRP-32, T-DB-NET-01) except the backoffice
// ticket-review ids T-REV-05/T-REV-06 that P3-10a owns; P3-05 adds the Travel Partner rows (onboarding switch on
// profile / vehicle / first cash opt-in and KYC-005: T-TRV-01 … T-TRV-04); P3-06 adds the shipments rows (SHIP-001 …
// SHIP-006, the PD-42 drafts row and the encryption row: T-SHP-01 … T-SHP-28, T-DB-SHP-01) except the duplicate E2E
// (T-E2E-SHP-02, P3-09); P3-07 adds the pricing rows (PRICE-001 … PRICE-003 and the OP-10 sync: T-PRC-01 … T-PRC-09);
// P3-08 adds the backoffice review-item rows (subscriber, SLA sweeper incl. its P3-11 rows, schema: T-REV-01 …
// T-REV-04, T-DB-OPS-01); P3-10a adds the staff-queue rows of backoffice spec §17 (TRIP-002, KYC-002, App Flow §11.2,
// moot items, admin AC 1: T-REV-05 … T-REV-17) and the route-distance decision row of network spec §17 (T-NET-10),
// and takes T-REV-05/T-REV-06 off the later list; P3-09 adds the screen rows (T-E2E-TRP-01, T-E2E-SHP-01), the
// ROUTE-002 row of network spec §17 (T-NET-09, GET /places) and takes T-E2E-SHP-02 off the later list. Test ids
// may carry digits in a segment (T-E2E-…); before P3-09 the E2E ids were not read at all. P3-10 adds the console
// screen row of backoffice spec §17 (T-E2E-REV-01). P3-11 closes the phase: every row of the requirement-to-test
// tables of the network, shipments and backoffice specifications is in scope (adding the schema-check rows and the
// event-payload row, T-EVT-01, whose test lives in packages/contracts/test), except the P3 exit demo on staging
// (T-E2E-TRP-02, T-E2E-SHP-03): staging deploys are paused and the demo on real schedule data waits for the train-data
// vendor (network OP-23), so those two ids are on the later list. P4-01 adds the schema row of marketplace spec §20
// (tables, CHECKs, partial uniques, views, FKs, grants: T-DB-MKT-01); every other marketplace row belongs to a later
// P4 task, which adds its own pattern. P4-02 adds the matching rows (MATCH-001, MATCH-002, MATCH-003, MATCH-006,
// NFR-PERF-02: T-MTC-01 … T-MTC-15); the screen test the MATCH-003 row names (T-E2E-MKT-01) belongs to P4-09.
// P4-03 adds the request, offer, reject/decline, withdraw and switch rows (BOOK-001, BOOK-008 AC 1, workflow 1–3
// and 5, BOOK-002 reject / decline, P4-03 switches: T-BKG-01 … T-BKG-11); the BOOK-008 AC 2 and AC 3 rows are accept
// tests (P4-04). P4-05 adds the sweeper rows (BOOK-004 REQUESTED/OFFERED, SHIP-005, TRIP-006, TRIP-006 completion:
// T-SWM-01 … T-SWM-04). P4-06 adds the match-alert rows and the booking-notification row (MATCH-005, NOTIF-001 rows
// of §16, OP-31: T-ALR-01 … T-ALR-03, T-NTF-MKT-01). P4-08 adds the cancel-while-awaiting-payment rows (BOOK-005 AAP
// row, OP-14; BOOK-006, PD-17: T-BKG-13, T-REL-01); P4-08a adds the threshold rows (RATE-002, window and voids:
// T-REL-02, T-REL-03) and, through the whole backoffice table, its review-item row (T-REV-18, OP-21). P4-09 adds the
// screen row (T-E2E-MKT-01 … T-E2E-MKT-03) and takes T-E2E-MKT-01 off the later list. P4-10 closes the phase: every
// row of marketplace spec §20 is in scope (so also the P4-04 accept, P4-07 cascade, P4-11 change, concurrency and
// state-machine rows: T-ACC-*, T-CAS-*, T-CHG-*, T-CON-01, T-CON-02, T-BKG-12, T-BKG-14), except the P4 exit demo on
// staging (T-E2E-MKT-04, staging deploys paused, as the P3 demo). The privacy scan T-PRV-01, which no P4 task owned,
// came off the later list with its P4 follow-up (test/marketplace/privacy.test.ts; product-owner decision).
// P5-01 adds the schema and view rows of money spec §22 (tables, CHECKs, partial uniques, FKs, grants, triggers:
// T-DB-MON-01; `ldg_v_party_dues`: T-DB-MON-02); every other money row belongs to a later P5 task, which adds its own
// pattern. P5-02 adds the ledger-core rows (balanced journals T-LDG-01, party balance T-LDG-02/03, sub-ledger rules
// T-LDG-04, rule builders T-LDG-05, `ledger.balance-proof` T-LDG-06); the ledger property row (T-LDG-10) is P5-11's.
// P5-03 adds the payment-port and webhook rows (port contract T-PAY-01, webhook store/outbox/duplicates/signature
// T-PAY-02, webhook with the database down T-PAY-03); the provider-truth, amount/order, one-order and call-log rows
// (T-PAY-04 … T-PAY-07) act on attempt and refund transitions and belong to P5-04/P5-05. P5-04 adds them and the
// checkout, capture, sweep and switch rows (T-PAY-10 … T-PAY-21); the capture-vs-expiry concurrency row (T-PAY-22)
// is P5-11's. P5-06 adds the payable-item and hold rows (T-PBL-01, T-HLD-01, T-HLD-02); the platform-share release
// row (T-RIN-01) needs the submission and E4 on DONE of P5-06a, which adds it (P5-06 tests the plan step). The P5-05
// refund rows (T-RFD-01 … T-RFD-04) are added with P5-06 (P5-05 left them out of scope). P5-06a adds the
// release-instruction rows (T-RIN-01 with the submission and E4 on DONE, T-RIN-02 … T-RIN-04; the row is shared with
// P5-11, whose failure-path suite extends them). P5-07 adds the dues rows (T-DUE-01 … T-DUE-13; the E27 revival row
// T-DUE-12 is shared with P5-11). P5-07a adds the dues-policy rows (T-DPO-01 … T-DPO-07). P5-08 adds the beneficiary
// rows (T-BEN-01 … T-BEN-07) and, through the whole backoffice table, its name-review row (T-REV-19, OP-14).
// P5-09 adds the reconciliation and reserve rows (T-RCN-01 … T-RCN-08). P5-10 adds the screen row
// (T-E2E-MON-01 … T-E2E-MON-04, apps/web/e2e/money.spec.ts); the notification row (T-NTF-MON-01) stays with a later
// task, and the vendor-sandbox exit row (T-E2E-MON-05) needs staging. P5-11 closes the phase: every row of money spec
// §22 is in scope (so also the ledger property row T-LDG-10, the capture-vs-expiry concurrency row T-PAY-22, the
// integration exit row T-PAY-40 and the notification row T-NTF-MON-01, which no other P5 task owned), except the
// vendor-sandbox exit on staging (T-E2E-MON-05: the vendor, money OP-1, and staging deploys), on the later list.
// P6-01 adds the custody schema rows of custody spec §21 (tables, CHECKs, uniques, FKs, grants, triggers: T-DB-CUS-01;
// orphan checks: T-DB-CUS-02); every other custody row belongs to a later P6 task, which adds its own pattern.
// P6-05 adds the reveal, approach, alert, packing-gap, delivery-message and review-item rows (T-CSW-01 … T-CSW-07).
// P6-06 adds the evidence rows: upload and checksum, missing photo, access, integrity, packing session and the signed
// export (T-EVD-01 … 05, 07; the spec has no T-EVD-06). The privacy row T-PRV-CUS-01 spans the recipient flow and
// stays with P6-07; P6-06 already has an evidence part of it.
// P6-08 adds the camera and offline-queue row (T-UI-CUS-01), whose unit tests live in packages/ui/test.
// P6-09 adds the screen rows (T-E2E-CUS-04 … 06, apps/web/e2e/handover.spec.ts), the `/r/*` check (T-E2E-CUS-03) and
// the trip handover list (T-TRH-01).
// P6-10 closes the phase: every row of custody spec §21 is in scope — also the notification row (T-NTF-CUS-01,
// test/custody/reveal-alerts.test.ts) and the two P6 exit rows: T-E2E-CUS-01 (the two-phone journey, at the API level
// in test/custody/p6-exit.test.ts and on the screens in apps/web/e2e/p6-exit.spec.ts) and T-E2E-CUS-02 / T-CSH-03
// (cash commission → DUES restriction → the paid dues link lifts it, same two files).
// The root turbo.json lists docs/approved/modules, apps/web/e2e, packages/contracts/test and packages/ui/test as inputs
// of this package's test task.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../..');
/** Table rows whose requirement column names one of these is in scope. */
const P2_SCOPE = /P2-12|AUTH-00[1-5]|P2-08a/;
/** Network spec §17 rows of P3-02 (seeds) and P3-03 (train data, route distance, train status, providers). */
const P3_NETWORK_SCOPE =
  /ROUTE-001|INT-06|TRIP-001 workflow 3|arch §8\.2: neither|Distance properties|TRIP-005: train running status|Provider timeouts|Stage guard/;
/** Network spec §17 rows of P3-04 (trips). */
const P3_TRIP_SCOPE = /TRIP-00[1-6]|AUTH-005 AC 2|arch §10\.2/;
/** Network spec §17 rows of P3-05 (Travel Partner profile, vehicles and documents). */
const P3_TRAVELER_SCOPE = /P3-11: profile \/ vehicle|KYC-005/;
/** Shipments spec §17 rows of P3-06 (parcels: drafts, publish gates, withdraw, cancel, draft deletion, privacy). */
const P3_SHIPMENT_SCOPE = /SHIP-00[1-6]|PD-42 \/ AUTH-004|Encryption, no recipient data/;
/** Shipments spec §17 rows of P3-07 (pricing function, quotes, draft estimate, price-config sync). */
const P3_PRICING_SCOPE = /PRICE-00[1-3]|Bands\/prices sync from config/;
/** Backoffice spec §17 rows of P3-08 (review-item subscriber, SLA sweeper and its P3-11 rows, schema checks). */
const P3_REVIEW_ITEM_SCOPE =
  /P3-08|P3-11: never for a closed item|P3-11: again after|Schema checks of §2\.1/;
/** Backoffice spec §17 rows of P3-10a (ticket, KYC and route-distance queues, moot items, the authorisation matrix). */
const P3_REVIEW_QUEUE_SCOPE = /TRIP-002|KYC-002|App Flow §11\.2|Moot items|Admin common AC 1/;
/** Network spec §17 row of P3-10a (ops decisions on route distance). */
const P3_ROUTE_DECISION_SCOPE = /P3-10a route distance/;
/** Network and shipments spec §17 rows of P3-09 (trip and parcel screens, GET /places). */
const P3_SCREENS_SCOPE = /P3-09 screens|P3-09 parcel screens|ROUTE-002/;
/** Backoffice spec §17 row of P3-10 (the KYC, ticket and route-distance console screens). */
const P3_REVIEW_SCREENS_SCOPE = /P3-10 screens/;
/** Marketplace spec §20 row of P4-01 (marketplace tables and views). */
const P4_SCHEMA_SCOPE = /P4-01 schema/;
/** Marketplace spec §20 rows of P4-02 (matching and reverse query, switches, performance). */
const P4_MATCHING_SCOPE = /^(MATCH-00[1236]|NFR-PERF-02)/;
/** Marketplace spec §20 rows of P4-03 (requests, offers, reject, decline, withdraw, switches). */
const P4_BOOKING_SCOPE =
  /^(BOOK-001|BOOK-008 AC 1|BOOK-008 workflow|BOOK-008 5|BOOK-002 reject|P4-03 switches)/;
/** Marketplace spec §20 rows of P4-05 (sweepers `sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress`). */
const P4_SWEEPER_SCOPE = /^(BOOK-004 \(REQUESTED\/OFFERED\)|.*\bP4-05\b)/;
/** Marketplace spec §20 rows of P4-06 (match alerts and the §16 booking notifications). */
const P4_ALERT_SCOPE = /^(MATCH-005|NOTIF-001 rows of §16)/;
/** Marketplace spec §20 rows of P4-08 (cancel while awaiting payment, the traveler's reliability mark). */
const P4_RELIABILITY_SCOPE = /^(BOOK-005 AAP row|BOOK-006, PD-17; P4-08)/;
/** Marketplace spec §20 rows of P4-08a (reliability threshold, window and voids). */
const P4_THRESHOLD_SCOPE = /^(RATE-002; P4-08a|P4-08a window and voids)/;
/** Marketplace spec §20 row of P4-09 (the marketplace screens). */
const P4_SCREENS_SCOPE = /^P4-09 screens/;
/** P4-10: every row of marketplace spec §20. */
const P4_PHASE_SCOPE = /./;
/** Money spec §22 rows of P5-01 (money and ledger tables, the `ldg_v_party_dues` view). */
const P5_SCHEMA_SCOPE = /^(P5-01 schema|`ldg_v_party_dues`$)/;
/** Money spec §22 rows of P5-02 (ledger core: posting API, sub-ledgers, rule builders, balance proof). */
/** Money spec §22 rows of P5-03 (payment port contract, webhook ingestion, webhook with the database down). */
const P5_PAYMENT_SCOPE =
  /^(P5-03 port contract|Webhook store \+ outbox; duplicates; signature|Webhook with DB down)/;
/** Money spec §22 rows of P5-04 (checkout, provider truth, capture handler, automatic refund, sweeps, switches). */
const P5_CHECKOUT_SCOPE =
  /^(Provider truth|Amount\/order check|One order per attempt|Provider call log, privacy|P5-04 checkout|PAY-002, BOOK-003 AC 1 on-time capture|PD-31 late capture|PAY-002 other captures|Late success transitions|BOOK-004, PD-08 sweep: check before expire|PD-31 15-minute defer|Expiry effects|Polling|BR-44 switches \(Plan P5-04\))/;
/** Money spec §22 rows of P5-06 (payable items, holds and the staff hold commands). */
/** Money spec §22 rows of P5-05 (refund request and success, UNKNOWN resolution, FAILED retries, alert). */
const P5_REFUNDS_SCOPE =
  /^(P5-05 refund request and success|UNKNOWN resolution|FAILED retries|Alert)/;
const P5_PAYABLES_SCOPE = /^(P5-06 payable items|Holds$)/;
/** Money spec §22 rows of P5-06a (release-instruction state machine: submit, DONE → E4, UNKNOWN, retries). */
const P5_RELEASES_SCOPE = /^(Platform-share release|P5-06a, P5-11 release instruction failures)/;
/** Money spec §22 rows of P5-07 (dues: charges and reads, link, allocation, overpayment, ageing, write-off, revival). */
const P5_DUES_SCOPE =
  /^(P5-07 dues charge and reads|Payment link$|Allocation, E14, E15|Overpayment|Re-verify on change|`dues-age`, `writeoff-candidates`|Write-off E26\/E21|E27 revival|`GET \/me\/dues`)/;
/** Money spec §22 rows of P5-07a (dues policy: amount and age triggers, write-off, auto-lift, idempotency, resume). */
const P5_DUES_POLICY_SCOPE =
  /^(P5-07a amount trigger|Age trigger$|Written-off keeps counting|Auto-lift$|Staff cannot lift `DUES`|Idempotent, own transaction|Lift resumes publishing)/;
/** Money spec §22 rows of P5-08 (beneficiaries: first account, replacement, failures). */
const P5_BENEFICIARY_SCOPE = /^(P5-08 first account|Replacement$|Failures$)/;
/** Money spec §22 rows of P5-09 (reconciliation; E22 reserve). */
const P5_RECONCILIATION_SCOPE = /^(P5-09 reconciliation|E22 reserve)$/;
/** Money spec §22 row of P5-10 (the pay, dues and payout-account screens). */
const P5_SCREENS_SCOPE = /^P5-10 screens$/;
/** P5-11: every row of money spec §22. */
const P5_PHASE_SCOPE = /./;
const P5_LEDGER_SCOPE =
  /^(P5-02 balanced journals|Party balance in the posting transaction|Sub-ledger rules, chart seed|Rule builders \(P5 set\)|`ledger\.balance-proof`$)/;
/** Custody spec §21 rows of P6-01 (custody and support-case tables, forward FKs, orphan checks). */
const P6_SCHEMA_SCOPE = /^(P6-01 schema|Orphan checks$)/;
/** Custody spec §21 rows of P6-02 (delivery creation, stage times, trip completion, backfill, recipient link, regenerate). */
const P6_DELIVERY_SCOPE =
  /^(P6-02 delivery on CONFIRMED|Stage times, car reveal, delay updates$|Trip completion read|Backfill \(marketplace OP-33\)$|Recipient link through comms|Counterparty regenerate \(P6-02\)$)/;
/**
 * Custody spec §21 rows of P6-03 (code display, verification either side, attempts and lockout, idempotent and
 * concurrent success, the PD-26 account check, offline entry, cash confirmation and E8, COD E9 and online E2,
 * `pay_person_fy_gross`, early delivery, return verification). T-HND-12 (outbound scan over a full journey with the
 * recipient's delivery) came with P6-07 (`test/custody/recipient.test.ts`).
 */
const P6_HANDOVER_SCOPE =
  /^(Code display rules$|HAND-004 verification either side|HAND-004 AC [12]\b|Idempotent success; both sides at once$|PD-26 account check$|Offline entry, LATE_SYNC flag$|Cash confirmation and E8|COD and E9; online E2|`pay_person_fy_gross` once per earning event$|Early delivery|Return verification$)/;
/** P6-04: the custody §21 rows of pending-sync reports and handover claims (T-PND-01 … 06). */
const P6_OFFLINE_SCOPE =
  /^(P6-04 pending reports$|HAND-004 AC 6; pickup vs sender cancel|Offline entry after a pending report$|Unverified report at the deadline|Handover claims$)/;
/**
 * P6-05: the custody §21 rows of the seat reveal, approach taps, sync and overdue alerts, packing gap, the delivery
 * messages and the review items (T-CSW-01 … 07).
 */
const P6_ALERT_SCOPE =
  /^(P6-05 reveal$|Approach taps$|Sync alert \(HAND-004|HAND-013 overdue$|Packing gap$|Delivery messages \(§17|Review items exactly once)/;
/** P6-06: the custody §21 evidence rows (T-EVD-01 … 05, 07). */
const P6_EVIDENCE_SCOPE =
  /^(P6-06 evidence upload$|HAND-004 AC 4, BR-29$|HAND-007 access$|Integrity$|Packing session$|Export signature \(arch §8\.10 step 7\)$)/;
/**
 * P6-07: the custody §21 rows of recipient access (T-RCP-01 … 05), the support-case subscribers and staff reads
 * (T-SUP-01 … 03) and the privacy scan (T-PRV-CUS-01).
 */
const P6_RECIPIENT_SCOPE =
  /^(P6-07 recipient OTP and session|Recipient scope \(HAND-006 AC 1\)$|Recipient codes after tap; recipient deliver$|Recipient regenerate$|Lost-claim timing|Recipient report → support case$|`rematch_failed` → support case|Support-case model$|Privacy$)/;
/** P6-08: the custody §21 row of the camera pipeline and the offline queue (T-UI-CUS-01, packages/ui/test). */
const P6_CAMERA_OFFLINE_SCOPE = /^P6-08 offline queue$/;
/** P6-09a: the custody §21 rows of the delivery monitor (T-DMN-01) and the party delivery view (T-DLV-06). */
const P6_MONITOR_SCOPE = /^P6-09a (monitor$|delivery view)/;
/** P6-09: the custody §21 rows of the screens (T-E2E-CUS-04 … 06), the `/r/*` check (T-E2E-CUS-03) and T-TRH-01. */
const P6_SCREENS_SCOPE = /^(P6-09 screens|P6-09 trip handovers|`\/r\/\*` check)/;
/** P6-10: every row of custody spec §21 (the notification row and the P6 exit rows included). */
const P6_PHASE_SCOPE = /./;
/** P3-11: every row of the P3 specifications' requirement-to-test tables. */
const P3_PHASE_SCOPE = /./;
/**
 * Ids in scope rows that a later task owns: the P3 and P4 exit demos on staging (network OP-23, staging deploys paused)
 * and the P5 vendor-sandbox exit (money OP-1, staging deploys paused).
 */
const LATER = new Set<string>(['T-E2E-TRP-02', 'T-E2E-SHP-03', 'T-E2E-MKT-04', 'T-E2E-MON-05']);
/** Each specification with the requirement pattern of its in-scope rows. */
const spec = (file: string, scope: RegExp): [string, RegExp] => [
  join(ROOT, 'docs/approved/modules', file),
  scope,
];
const SPECS = [
  spec('access.md', P2_SCOPE),
  spec('comms.md', P2_SCOPE),
  spec('platform.md', P2_SCOPE),
  spec('network.md', P3_NETWORK_SCOPE),
  spec('network.md', P3_TRIP_SCOPE),
  spec('network.md', P3_TRAVELER_SCOPE),
  spec('shipments.md', P3_SHIPMENT_SCOPE),
  spec('shipments.md', P3_PRICING_SCOPE),
  spec('backoffice.md', P3_REVIEW_ITEM_SCOPE),
  spec('backoffice.md', P3_REVIEW_QUEUE_SCOPE),
  spec('network.md', P3_ROUTE_DECISION_SCOPE),
  spec('network.md', P3_SCREENS_SCOPE),
  spec('shipments.md', P3_SCREENS_SCOPE),
  spec('backoffice.md', P3_REVIEW_SCREENS_SCOPE),
  spec('network.md', P3_PHASE_SCOPE),
  spec('shipments.md', P3_PHASE_SCOPE),
  spec('backoffice.md', P3_PHASE_SCOPE),
  spec('marketplace.md', P4_SCHEMA_SCOPE),
  spec('marketplace.md', P4_MATCHING_SCOPE),
  spec('marketplace.md', P4_BOOKING_SCOPE),
  spec('marketplace.md', P4_SWEEPER_SCOPE),
  spec('marketplace.md', P4_ALERT_SCOPE),
  spec('marketplace.md', P4_RELIABILITY_SCOPE),
  spec('marketplace.md', P4_THRESHOLD_SCOPE),
  spec('marketplace.md', P4_SCREENS_SCOPE),
  spec('marketplace.md', P4_PHASE_SCOPE),
  spec('money.md', P5_SCHEMA_SCOPE),
  spec('money.md', P5_LEDGER_SCOPE),
  spec('money.md', P5_PAYMENT_SCOPE),
  spec('money.md', P5_CHECKOUT_SCOPE),
  spec('money.md', P5_REFUNDS_SCOPE),
  spec('money.md', P5_PAYABLES_SCOPE),
  spec('money.md', P5_RELEASES_SCOPE),
  spec('money.md', P5_DUES_SCOPE),
  spec('money.md', P5_DUES_POLICY_SCOPE),
  spec('money.md', P5_BENEFICIARY_SCOPE),
  spec('money.md', P5_RECONCILIATION_SCOPE),
  spec('money.md', P5_SCREENS_SCOPE),
  spec('money.md', P5_PHASE_SCOPE),
  spec('custody.md', P6_SCHEMA_SCOPE),
  spec('custody.md', P6_DELIVERY_SCOPE),
  spec('custody.md', P6_HANDOVER_SCOPE),
  spec('custody.md', P6_OFFLINE_SCOPE),
  spec('custody.md', P6_ALERT_SCOPE),
  spec('custody.md', P6_EVIDENCE_SCOPE),
  spec('custody.md', P6_RECIPIENT_SCOPE),
  spec('custody.md', P6_CAMERA_OFFLINE_SCOPE),
  spec('custody.md', P6_MONITOR_SCOPE),
  spec('custody.md', P6_SCREENS_SCOPE),
  spec('custody.md', P6_PHASE_SCOPE),
];
const TEST_DIRS = [
  'apps/api/test',
  'apps/api/src',
  'apps/web/e2e',
  'packages/contracts/test',
  'packages/ui/test',
].map((d) => join(ROOT, d));
const TEST_ID = /\bT-[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-\d+\b/g;

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name.startsWith('.')) return [];
    if (statSync(path).isDirectory()) return filesUnder(path);
    return /\.(test|spec)\.tsx?$/.test(name) || dir.includes('/test') || dir.includes('/e2e')
      ? [path]
      : [];
  });
}

/** Test ids in the requirement-to-test rows in scope: `| requirement | test | level |`. */
function idsInScope(markdown: string, inScope: RegExp): string[] {
  const ids = new Set<string>();
  for (const line of markdown.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    // ['', requirement, test, level, ''] — a three-column table row whose test cell names ids.
    if (cells.length !== 5 || !inScope.test(cells[1] ?? '')) continue;
    for (const id of (cells[2] ?? '').match(TEST_ID) ?? []) ids.add(id);
  }
  return [...ids].sort();
}

describe('phase 2 traceability (P2-12)', () => {
  const required = new Map<string, string>();
  for (const [file, inScope] of SPECS) {
    for (const id of idsInScope(readFileSync(file, 'utf8'), inScope)) {
      if (!LATER.has(id) && !required.has(id)) required.set(id, file); // first spec that names it
    }
  }
  const corpus = TEST_DIRS.flatMap(filesUnder)
    .filter((f) => !f.endsWith('traceability.test.ts'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');

  it('reads the P2-12 rows of the three specifications', () => {
    // A sample from each specification, so a table format change fails here instead of passing empty.
    for (const id of ['T-OTP-07', 'T-SES-02', 'T-SEC-01', 'T-SEC-02', 'T-RST-01', 'T-RST-09']) {
      expect(required.get(id)).toMatch(/access\.md$/);
    }
    expect(required.get('T-NTF-15')).toMatch(/comms\.md$/);
    expect(required.get('T-MSG-08')).toMatch(/platform\.md$/);
    expect(required.get('T-MSG-12')).toBeDefined();
    expect(required.get('T-NET-08')).toMatch(/network\.md$/);
    for (const id of ['T-NET-01', 'T-NET-05', 'T-NET-07', 'T-NET-11', 'T-NET-12']) {
      expect(required.get(id)).toMatch(/network\.md$/);
    }
    for (const id of ['T-TRP-01', 'T-TRP-15', 'T-TRP-28', 'T-TRP-32', 'T-DB-NET-01']) {
      expect(required.get(id)).toMatch(/network\.md$/);
    }
    for (const id of ['T-TRV-01', 'T-TRV-02', 'T-TRV-03', 'T-TRV-04']) {
      expect(required.get(id)).toMatch(/network\.md$/);
    }
    for (const id of ['T-SHP-01', 'T-SHP-13', 'T-SHP-17', 'T-SHP-28', 'T-DB-SHP-01']) {
      expect(required.get(id)).toMatch(/shipments\.md$/);
    }
    for (const id of ['T-PRC-01', 'T-PRC-02', 'T-PRC-05', 'T-PRC-08', 'T-PRC-09']) {
      expect(required.get(id)).toMatch(/shipments\.md$/);
    }
    for (const id of ['T-REV-01', 'T-REV-02', 'T-REV-03', 'T-REV-04', 'T-DB-OPS-01']) {
      expect(required.get(id)).toMatch(/backoffice\.md$/);
    }
    for (const id of ['T-REV-05', 'T-REV-06', 'T-REV-09', 'T-REV-14', 'T-REV-16', 'T-REV-17']) {
      expect(required.get(id)).toMatch(/(backoffice|network)\.md$/);
    }
    expect(required.get('T-NET-10')).toMatch(/network\.md$/);
    expect(required.get('T-NET-09')).toMatch(/network\.md$/);
    expect(required.get('T-E2E-TRP-01')).toMatch(/network\.md$/);
    expect(required.get('T-E2E-SHP-01')).toMatch(/shipments\.md$/);
    expect(required.get('T-E2E-SHP-02')).toMatch(/shipments\.md$/);
    expect(required.get('T-E2E-REV-01')).toMatch(/backoffice\.md$/);
    // P3-11: the whole tables of the P3 specifications, less the staging exit demo.
    for (const id of ['T-EVT-01', 'T-DB-NET-02', 'T-DB-SHP-02']) {
      expect(required.get(id)).toMatch(/(network|shipments|backoffice)\.md$/);
    }
    expect(required.get('T-DB-MKT-01')).toMatch(/marketplace\.md$/);
    for (const id of ['T-MTC-01', 'T-MTC-08', 'T-MTC-12', 'T-MTC-13', 'T-MTC-15']) {
      expect(required.get(id)).toMatch(/marketplace\.md$/);
    }
    for (const id of ['T-BKG-01', 'T-BKG-04', 'T-BKG-08', 'T-BKG-10', 'T-BKG-11']) {
      expect(required.get(id)).toMatch(/marketplace\.md$/);
    }
    // P4-10: the whole marketplace table, less the staging exit demo; the privacy scan from its P4 follow-up.
    for (const id of ['T-BKG-12', 'T-BKG-14', 'T-ACC-01', 'T-ACC-06', 'T-CAS-01', 'T-CHG-03']) {
      expect(required.get(id)).toMatch(/marketplace\.md$/);
    }
    for (const id of ['T-CON-01', 'T-CON-02']) expect(required.get(id)).toMatch(/marketplace\.md$/);
    expect(required.has('T-E2E-MKT-04')).toBe(false);
    expect(required.get('T-PRV-01')).toMatch(/marketplace\.md$/);
    for (const id of ['T-E2E-MKT-01', 'T-E2E-MKT-02', 'T-E2E-MKT-03']) {
      expect(required.get(id)).toMatch(/marketplace\.md$/);
    }
    for (const id of ['T-BKG-13', 'T-REL-01', 'T-REL-02', 'T-REL-03']) {
      expect(required.get(id)).toMatch(/marketplace\.md$/);
    }
    expect(required.get('T-REV-18')).toMatch(/backoffice\.md$/);
    for (const id of ['T-ALR-01', 'T-ALR-02', 'T-ALR-03', 'T-NTF-MKT-01']) {
      expect(required.get(id)).toMatch(/marketplace\.md$/);
    }
    for (const id of ['T-DB-MON-01', 'T-DB-MON-02']) expect(required.get(id)).toMatch(/money\.md$/);
    for (const id of ['T-DB-CUS-01', 'T-DB-CUS-02'])
      expect(required.get(id)).toMatch(/custody\.md$/);
    for (const id of ['T-DLV-01', 'T-DLV-02', 'T-DLV-03', 'T-DLV-04', 'T-DLV-05', 'T-HND-08'])
      expect(required.get(id)).toMatch(/custody\.md$/);
    expect(required.get('T-HND-12')).toMatch(/custody\.md$/);
    for (let n = 1; n <= 11; n++) {
      if (n === 8) continue;
      expect(required.get(`T-HND-${String(n).padStart(2, '0')}`)).toMatch(/custody\.md$/);
    }
    for (let n = 1; n <= 6; n++)
      expect(required.get(`T-PND-0${String(n)}`)).toMatch(/custody\.md$/);
    // P6-05; T-CSW-06 is also named in backoffice spec §17, which comes first in SPECS.
    for (const n of [1, 2, 3, 4, 5, 7])
      expect(required.get(`T-CSW-0${String(n)}`)).toMatch(/custody\.md$/);
    expect(required.get('T-CSW-06')).toBeDefined();
    // P6-06
    for (const n of [1, 2, 3, 4, 5, 7])
      expect(required.get(`T-EVD-0${String(n)}`)).toMatch(/custody\.md$/);
    expect(required.has('T-EVD-06')).toBe(false);
    // P6-07
    for (let n = 1; n <= 5; n++)
      expect(required.get(`T-RCP-0${String(n)}`)).toMatch(/custody\.md$/);
    for (let n = 1; n <= 3; n++)
      expect(required.get(`T-SUP-0${String(n)}`)).toMatch(/custody\.md$/);
    expect(required.get('T-PRV-CUS-01')).toMatch(/custody\.md$/);
    // P6-09a
    for (const id of ['T-DMN-01', 'T-DLV-06']) expect(required.get(id)).toMatch(/custody\.md$/);
    // P6-09
    for (const id of ['T-E2E-CUS-03', 'T-E2E-CUS-04', 'T-E2E-CUS-05', 'T-E2E-CUS-06', 'T-TRH-01'])
      expect(required.get(id)).toMatch(/custody\.md$/);
    // P6-10: the notification row and the P6 exit rows.
    for (const id of ['T-NTF-CUS-01', 'T-E2E-CUS-01', 'T-E2E-CUS-02', 'T-CSH-03'])
      expect(required.get(id)).toMatch(/custody\.md$/);
    // Also named in money spec §22 (the handover postings row), which comes first in SPECS.
    for (const id of ['T-CSH-01', 'T-CSH-02', 'T-FYG-01']) expect(required.get(id)).toBeDefined();
    for (const id of ['T-LDG-01', 'T-LDG-02', 'T-LDG-03', 'T-LDG-04', 'T-LDG-05', 'T-LDG-06']) {
      expect(required.get(id)).toMatch(/money\.md$/);
    }
    for (const id of ['T-PAY-01', 'T-PAY-02', 'T-PAY-03'])
      expect(required.get(id)).toMatch(/money\.md$/);
    // P5-04: checkout, provider truth, capture handler, automatic refund, sweeps, switches (and the call-log privacy
    // row, whose T-PRV-MON-01 grows with the refund, link and beneficiary flows of P5-05/P5-07/P5-08).
    for (let n = 4; n <= 21; n++) {
      if (n === 8 || n === 9) continue;
      expect(required.get(`T-PAY-${String(n).padStart(2, '0')}`)).toMatch(/money\.md$/);
    }
    expect(required.get('T-PRV-MON-01')).toMatch(/money\.md$/);
    for (const id of ['T-RFD-01', 'T-RFD-02', 'T-RFD-03', 'T-RFD-04'])
      expect(required.get(id)).toMatch(/money\.md$/);
    for (const id of ['T-PBL-01', 'T-HLD-01', 'T-HLD-02'])
      expect(required.get(id)).toMatch(/money\.md$/);
    for (const id of ['T-RIN-01', 'T-RIN-02', 'T-RIN-03', 'T-RIN-04'])
      expect(required.get(id)).toMatch(/money\.md$/);
    for (let n = 1; n <= 13; n++) {
      expect(required.get(`T-DUE-${String(n).padStart(2, '0')}`)).toMatch(/money\.md$/);
    }
    for (let n = 1; n <= 7; n++) {
      expect(required.get(`T-DPO-${String(n).padStart(2, '0')}`)).toMatch(/money\.md$/);
    }
    for (let n = 1; n <= 7; n++) {
      expect(required.get(`T-BEN-${String(n).padStart(2, '0')}`)).toMatch(/money\.md$/);
    }
    for (let n = 1; n <= 8; n++) {
      expect(required.get(`T-RCN-${String(n).padStart(2, '0')}`)).toMatch(/money\.md$/);
    }
    expect(required.get('T-REV-19')).toMatch(/backoffice\.md$/);
    for (let n = 1; n <= 4; n++) {
      expect(required.get(`T-E2E-MON-${String(n).padStart(2, '0')}`)).toMatch(/money\.md$/);
    }
    // P5-11 closes the phase: the property, concurrency, integration-exit and notification rows; the vendor-sandbox
    // exit stays on the later list.
    for (const id of ['T-LDG-10', 'T-PAY-22', 'T-PAY-40', 'T-NTF-MON-01']) {
      expect(required.get(id)).toMatch(/money\.md$/);
    }
    expect(required.has('T-E2E-MON-05')).toBe(false);
    expect(required.has('T-E2E-TRP-02')).toBe(false);
    expect(required.has('T-E2E-SHP-03')).toBe(false);
  });

  it('every test id in scope appears in a test file', () => {
    const missing = [...required.keys()].filter(
      (id) => !new RegExp(`\\b${id}(?!\\d)`).test(corpus),
    );
    expect(missing).toEqual([]);
  });
});
