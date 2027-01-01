-- P6-04: pending-sync reports (custody spec §7.1; marketplace spec §2.1; schema §8.2). One PENDING report per
-- (booking, type): a repeated report (a retry with a new Idempotency-Key, or the other phone of the same party) returns
-- the existing row instead of holding a second one. A resolved report (APPLIED, SUPERSEDED) does not block a new one.
-- No table or column changes; `bkg_pending_report` exists since P4-01 and `cur_handover_stage.report_pending_at` since
-- P6-01 (custody spec OP-11).

CREATE UNIQUE INDEX "bkg_pending_report_pending_key" ON "app"."bkg_pending_report"("booking_id", "type")
  WHERE "status" = 'PENDING';
