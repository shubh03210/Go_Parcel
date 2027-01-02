-- P6-09a: indexes of the delivery monitor (custody spec §13; App Flow §11.1). No table or column changes.
-- `today` ranges over the stage window; stage rounds accumulate forever (two or more per delivery), so without it the
-- view would scan the whole history.
CREATE INDEX "cur_handover_stage_window_starts_at_idx" ON "app"."cur_handover_stage"("window_starts_at");

-- `pending-sync`, `claims` and the lockouts of `exceptions` look only at unverified rounds, a small live set next to
-- the verified history. The sweeper's `cur_handover_stage_sync_due_idx` also requires `sync_alerted_at IS NULL`, so it
-- misses the alerted rounds the monitor must still list.
CREATE INDEX "cur_handover_stage_unverified_idx" ON "app"."cur_handover_stage" ("sync_due_at")
  WHERE "verified_at" IS NULL;
