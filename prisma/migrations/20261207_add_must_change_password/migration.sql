-- Add must_change_password flag to merchants for secure temporary password onboarding
ALTER TABLE "merchants"
  ADD COLUMN IF NOT EXISTS "must_change_password" BOOLEAN NOT NULL DEFAULT false;
