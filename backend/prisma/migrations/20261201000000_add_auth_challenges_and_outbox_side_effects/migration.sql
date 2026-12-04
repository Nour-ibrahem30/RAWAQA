-- Additive migration: two new tables, no change to existing data.
-- Safe to apply on a live database (CREATE TABLE / CREATE INDEX / ADD CONSTRAINT on a new table only).

-- CreateTable
CREATE TABLE "auth_challenges" (
    "id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "nonceHash" TEXT NOT NULL,
    "bindingHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_side_effects" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "effect" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outbox_side_effects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "auth_challenges_nonceHash_key" ON "auth_challenges"("nonceHash");

-- CreateIndex
CREATE INDEX "auth_challenges_expiresAt_idx" ON "auth_challenges"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_side_effects_eventId_effect_key" ON "outbox_side_effects"("eventId", "effect");

-- CreateIndex
CREATE INDEX "outbox_side_effects_createdAt_idx" ON "outbox_side_effects"("createdAt");

-- AddForeignKey
ALTER TABLE "outbox_side_effects" ADD CONSTRAINT "outbox_side_effects_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "outbox_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;