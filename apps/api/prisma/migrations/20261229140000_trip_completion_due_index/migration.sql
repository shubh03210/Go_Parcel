-- P4-05 trip completion sweep (marketplace spec §10.3, OP-7; network spec §2.1, §5; Database Schema §1.3a, §7.1):
-- the due index of `trips.listDueComplete(now)` — IN_PROGRESS trips by scheduled last arrival, all modes (the
-- train-only index rte_trip_train_arrival_idx serves network.train-status). Hand-written objects:
-- prisma/raw-objects.yaml.
CREATE INDEX "rte_trip_completion_due_idx" ON "app"."rte_trip" ("last_arrival_at")
  WHERE "status" = 'IN_PROGRESS';
