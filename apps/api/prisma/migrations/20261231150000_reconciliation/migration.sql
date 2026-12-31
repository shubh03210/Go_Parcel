-- P5-09 reconciliation (money spec §13; architecture §8.5.4 E4f). Every settlement-report fee row posts E4f once:
-- the provider's id of the fee row is the journal's `provider_ref`, and a re-run of the same day (or a second runner)
-- cannot post it twice. Compensating journals (`reverses_entry_id` set) are not counted.
CREATE UNIQUE INDEX "ldg_journal_entry_e4f_provider_ref_key" ON "app"."ldg_journal_entry" ("provider_ref")
  WHERE "rule" = 'E4f' AND "reverses_entry_id" IS NULL;
