-- P5-05: the person a refund goes back to (money spec §7.6, schema §6.1). Set at request time (the booking's sender
-- for attempt refunds), carried as `personId` in `money.refund.succeeded` / `money.refund.failed` so comms can tell
-- the payer (REFUND_SUCCEEDED / REFUND_DELAYED). Nullable: rows of earlier versions have none.

-- AlterTable
ALTER TABLE "app"."pay_refund" ADD COLUMN     "payer_person_id" UUID;

-- CreateIndex
CREATE INDEX "pay_refund_payer_person_id_idx" ON "app"."pay_refund"("payer_person_id");

-- AddForeignKey
ALTER TABLE "app"."pay_refund" ADD CONSTRAINT "pay_refund_payer_person_id_fkey" FOREIGN KEY ("payer_person_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
