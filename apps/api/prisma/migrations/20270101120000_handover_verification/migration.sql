-- P6-03 handover verification (custody spec §6, OP-18, OP-31; schema §6.2, §8.1): the append table
-- `cur_exception_report` (the traveler's exception description, encrypted) and one E8/E9 dues item per booking
-- (partial UNIQUE on `ldg_dues_item(booking_id) WHERE source = 'CASH_COMMISSION'`).

-- CreateTable
CREATE TABLE "app"."cur_exception_report" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "delivery_id" UUID NOT NULL,
    "cause" TEXT NOT NULL,
    "description_enc" BYTEA NOT NULL,
    "reported_by_user_id" UUID NOT NULL,

    CONSTRAINT "cur_exception_report_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cur_exception_report_delivery_id_created_at_idx" ON "app"."cur_exception_report"("delivery_id", "created_at");

-- CreateIndex
CREATE INDEX "cur_exception_report_reported_by_user_id_idx" ON "app"."cur_exception_report"("reported_by_user_id");

-- AddForeignKey
ALTER TABLE "app"."cur_exception_report" ADD CONSTRAINT "cur_exception_report_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_exception_report" ADD CONSTRAINT "cur_exception_report_reported_by_user_id_fkey" FOREIGN KEY ("reported_by_user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------------------
-- CHECKs, partial index, append-only trigger (raw-objects.yaml)
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE "app"."cur_exception_report"
  ADD CONSTRAINT "cur_exception_report_cause_chk" CHECK ("cause" IN ('LOSS_REPORTED', 'DAMAGE_REPORTED'));

CREATE TRIGGER "cur_exception_report_append_only" BEFORE UPDATE OR DELETE ON "app"."cur_exception_report"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();

CREATE UNIQUE INDEX "ldg_dues_item_cash_commission_booking_key" ON "app"."ldg_dues_item"("booking_id")
  WHERE "source" = 'CASH_COMMISSION';

-- ---------------------------------------------------------------------------------------------------------
-- Grants (custody spec §2.2): append-only → SELECT, INSERT
-- ---------------------------------------------------------------------------------------------------------

GRANT SELECT, INSERT ON "app"."cur_exception_report" TO api_rw, worker_rw;
