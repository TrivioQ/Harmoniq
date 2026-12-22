-- M-3 (security audit 2026-12): per-account lockout after repeated wrong second-factor codes.
ALTER TABLE "User" ADD COLUMN "mfaFailedAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN "mfaLockedUntil" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "mfaLockouts" INTEGER NOT NULL DEFAULT 0;
