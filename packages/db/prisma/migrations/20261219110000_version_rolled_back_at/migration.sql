-- B3: rollbacks record which version they took out, so "previous" never returns to it.
ALTER TABLE "ModuleVersion" ADD COLUMN "rolledBackAt" TIMESTAMP(3);

-- Backfill from the audit log: the version each past manual rollback replaced. (Past
-- auto-rollbacks recorded only the label they replaced, so they are left out.)
UPDATE "ModuleVersion" v SET "rolledBackAt" = a."createdAt"
  FROM (
    SELECT DISTINCT ON (metadata->>'fromVersionId') metadata->>'fromVersionId' AS version_id, "createdAt"
      FROM "AuditEvent"
     WHERE "action" = 'module.rollback' AND metadata ? 'fromVersionId'
     ORDER BY metadata->>'fromVersionId', "createdAt" DESC
  ) a
 WHERE v."id" = a.version_id;
