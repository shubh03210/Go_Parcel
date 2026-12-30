-- P5-04 (money spec §6.3, §6.4, OP-4; Database Schema §8.2): the attempt whose capture confirmed an online booking,
-- set on every online confirmation, so a redelivered `money.attempt.captured` of that attempt is a no-op and a capture
-- of any other attempt is refunded. FK to money's `pay_payment_attempt` (a higher layer may reference a lower one).
-- Due index of `marketplace.sweep-payment-due` (deadline order; schema §1.3a).

-- AlterTable
ALTER TABLE "app"."bkg_booking" ADD COLUMN     "confirmed_attempt_id" UUID;

-- CreateIndex
CREATE INDEX "bkg_booking_confirmed_attempt_id_idx" ON "app"."bkg_booking"("confirmed_attempt_id");

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_confirmed_attempt_id_fkey" FOREIGN KEY ("confirmed_attempt_id") REFERENCES "app"."pay_payment_attempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Payment-due sweep `marketplace.sweep-payment-due` (P5-04; schema §1.3a)
CREATE INDEX "bkg_booking_payment_due_idx" ON "app"."bkg_booking" ("payment_due_at")
  WHERE "status" = 'ACCEPTED_AWAITING_PAYMENT';
