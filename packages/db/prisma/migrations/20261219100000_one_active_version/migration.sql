-- VER-03 / CAN-01: at most one active and one canary version per module + environment.
-- Mutations lock the environment row (ManifestMutations); these indexes are the backstop.

-- 1. Concurrent deploys could leave several active (or canary) rows. Keep the most
--    recently activated one and set the others inactive, as a later deploy would have.
WITH ranked AS (
  SELECT "id", row_number() OVER (
    PARTITION BY "remoteModuleId", "environmentId"
    ORDER BY "activatedAt" DESC NULLS LAST, "deployedAt" DESC, "id" DESC
  ) AS rn
  FROM "ModuleVersion"
  WHERE "status" = 'active' AND "deletedAt" IS NULL
)
UPDATE "ModuleVersion" v SET "status" = 'inactive'
  FROM ranked r WHERE v."id" = r."id" AND r.rn > 1;

WITH ranked AS (
  SELECT "id", row_number() OVER (
    PARTITION BY "remoteModuleId", "environmentId"
    ORDER BY "deployedAt" DESC, "id" DESC
  ) AS rn
  FROM "ModuleVersion"
  WHERE "status" = 'canary' AND "deletedAt" IS NULL
)
UPDATE "ModuleVersion" v
   SET "status" = 'inactive', "trafficPercent" = NULL, "targeting" = NULL,
       "rolloutSchedule" = NULL, "currentBandIndex" = NULL
  FROM ranked r WHERE v."id" = r."id" AND r.rn > 1;

-- 2. Partial unique indexes (Prisma's schema language can't express these).
CREATE UNIQUE INDEX "ModuleVersion_one_active_key"
  ON "ModuleVersion" ("remoteModuleId", "environmentId")
  WHERE "status" = 'active' AND "deletedAt" IS NULL;

CREATE UNIQUE INDEX "ModuleVersion_one_canary_key"
  ON "ModuleVersion" ("remoteModuleId", "environmentId")
  WHERE "status" = 'canary' AND "deletedAt" IS NULL;
