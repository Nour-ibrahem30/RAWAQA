-- F-21: reconcile migration history with schema.prisma (columns that were
-- created in Neon with `prisma db push` and never captured in a migration).
--
-- Idempotent and NON-DESTRUCTIVE so it is safe on both:
--   * a fresh database built from migration history (columns missing), and
--   * the existing Neon database where the columns may already exist.
--
-- Nothing is dropped. The legacy products."color" column (from the init
-- migration) is kept; its values are copied into "colors" when "colors" is
-- empty. Dropping "color" is a separate, explicitly approved step.
-- Apply to a Neon BRANCH first and run `prisma migrate diff` afterwards.

ALTER TABLE "categories" ADD COLUMN IF NOT EXISTS "imageAlt" TEXT;

ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "colors" TEXT[] DEFAULT ARRAY[]::TEXT[];

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'products' AND column_name = 'color'
  ) THEN
    UPDATE "products"
    SET "colors" = ARRAY["color"]
    WHERE "color" IS NOT NULL AND "color" <> ''
      AND ("colors" IS NULL OR cardinality("colors") = 0);
  END IF;
END $$;
