-- G3: health samples say whether a failure happened loading the module or mounting it.
ALTER TABLE "ModuleHealthEvent" ADD COLUMN "phase" TEXT NOT NULL DEFAULT 'load';
