-- P2-05: `adm_pending_approval` (schema §8.4; access spec §2.1, §6.5; Plan P2-05, §10). Owned by backoffice (L8)
-- and created early, with the staff tables, so two-person commands (staff role grants, switch resume) can be
-- stored. Rank 0 in the canonical lock order (architecture §7.2).

-- CreateTable
CREATE TABLE "app"."adm_pending_approval" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "command" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "proposed_by_staff_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMPTZ NOT NULL,
    "decided_by_staff_id" UUID,
    "decided_at" TIMESTAMPTZ,
    "executed_at" TIMESTAMPTZ,

    CONSTRAINT "adm_pending_approval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "adm_pending_approval_proposed_by_staff_id_idx" ON "app"."adm_pending_approval"("proposed_by_staff_id");

-- CreateIndex
CREATE INDEX "adm_pending_approval_decided_by_staff_id_idx" ON "app"."adm_pending_approval"("decided_by_staff_id");

-- CreateIndex
CREATE INDEX "adm_pending_approval_status_created_at_idx" ON "app"."adm_pending_approval"("status", "created_at");

-- AddForeignKey
ALTER TABLE "app"."adm_pending_approval" ADD CONSTRAINT "adm_pending_approval_proposed_by_staff_id_fkey" FOREIGN KEY ("proposed_by_staff_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."adm_pending_approval" ADD CONSTRAINT "adm_pending_approval_decided_by_staff_id_fkey" FOREIGN KEY ("decided_by_staff_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------
-- Hand-written objects (raw-objects.yaml; access spec §2.1)
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE "app"."adm_pending_approval"
  -- Two people (schema §8.4): the approver or rejecter is never the proposer.
  ADD CONSTRAINT "adm_pending_approval_two_people_chk" CHECK ("decided_by_staff_id" <> "proposed_by_staff_id"),
  ADD CONSTRAINT "adm_pending_approval_status_chk" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')),
  -- A staff decision (APPROVED, REJECTED) names its decider and time; PENDING and EXPIRED have no decider.
  ADD CONSTRAINT "adm_pending_approval_decided_chk"
    CHECK (("status" IN ('APPROVED', 'REJECTED')) = ("decided_by_staff_id" IS NOT NULL AND "decided_at" IS NOT NULL)),
  -- Executed exactly when approved (the action handler runs in the approver's transaction, platform spec §7.2).
  ADD CONSTRAINT "adm_pending_approval_executed_chk" CHECK (("status" = 'APPROVED') = ("executed_at" IS NOT NULL));

-- ---------------------------------------------------------------------------------------------------------
-- Grants (platform spec §2.2; checked by T-DB-03): a mutable table
-- ---------------------------------------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON "app"."adm_pending_approval" TO api_rw, worker_rw;
