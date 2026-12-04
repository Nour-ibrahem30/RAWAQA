-- Remediation (additive only; safe on a live database).
-- F-06: append-only admin/system audit trail.
-- F-11: side-effect claims get a fencing token, attempt counter and last error.
-- Payments store the exact Kashier hosted-checkout URL (live/test safe resume).

ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "kashierSessionUrl" TEXT;

ALTER TABLE "outbox_side_effects" ADD COLUMN IF NOT EXISTS "claimToken" TEXT;
ALTER TABLE "outbox_side_effects" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "outbox_side_effects" ADD COLUMN IF NOT EXISTS "lastError" TEXT;

CREATE TABLE IF NOT EXISTS "admin_audit_logs" (
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "admin_audit_logs_targetType_targetId_createdAt_idx" ON "admin_audit_logs"("targetType", "targetId", "createdAt");
CREATE INDEX IF NOT EXISTS "admin_audit_logs_actorId_createdAt_idx" ON "admin_audit_logs"("actorId", "createdAt");
