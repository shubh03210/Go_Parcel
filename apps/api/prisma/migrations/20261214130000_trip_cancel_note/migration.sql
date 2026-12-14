-- Trip cancel note (P3-04; network spec §4.6: `POST /trips/{id}/cancel { reason, note? }`, the note at most
-- CANCEL_NOTE_MAX = 200 characters and required for reason OTHER, which the command checks). Schema §7.1 v1.7.
-- Expand-only: a new NULL column, so code before this migration keeps working.

-- AlterTable
ALTER TABLE "app"."rte_trip" ADD COLUMN "cancel_note" TEXT;

-- CHECK constraints (raw-objects.yaml)
ALTER TABLE "app"."rte_trip"
  ADD CONSTRAINT "rte_trip_cancel_note_chk" CHECK (char_length("cancel_note") BETWEEN 1 AND 200),
  -- A note only with a cancel reason
  ADD CONSTRAINT "rte_trip_cancel_note_reason_chk" CHECK ("cancel_note" IS NULL OR "cancel_reason" IS NOT NULL);
