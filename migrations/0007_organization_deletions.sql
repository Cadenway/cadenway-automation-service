CREATE TABLE "organization_deletions" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"applied_sequence" integer DEFAULT 0 NOT NULL,
	"runs_stopped" boolean DEFAULT false NOT NULL,
	"stop_delete_at" timestamp (3) with time zone,
	"deleted_at" timestamp (3) with time zone,
	"erased_at" timestamp (3) with time zone,
	"erasure_attempts" integer DEFAULT 0 NOT NULL,
	"next_erasure_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_deletions_sequence_check" CHECK ("organization_deletions"."applied_sequence" >= 0),
	CONSTRAINT "organization_deletions_tombstone_check" CHECK (("organization_deletions"."deleted_at" is null or "organization_deletions"."runs_stopped") and ("organization_deletions"."erased_at" is null or "organization_deletions"."deleted_at" is not null)),
	CONSTRAINT "organization_deletions_erasure_check" CHECK ("organization_deletions"."erasure_attempts" >= 0 and ("organization_deletions"."next_erasure_at" is null) = ("organization_deletions"."deleted_at" is null)),
	CONSTRAINT "organization_deletions_stop_check" CHECK (("organization_deletions"."stop_delete_at" is not null) = ("organization_deletions"."runs_stopped" and "organization_deletions"."deleted_at" is null))
);
--> statement-breakpoint
ALTER TABLE "organization_deletions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "organization_deletion_recovery" (
	"singleton" boolean PRIMARY KEY NOT NULL,
	"cursor" text,
	"full_scan_started_at" timestamp (3) with time zone,
	"last_full_scan_at" timestamp (3) with time zone,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_deletion_recovery_singleton_check" CHECK ("organization_deletion_recovery"."singleton"),
	CONSTRAINT "organization_deletion_recovery_cursor_check" CHECK ("organization_deletion_recovery"."cursor" is null or char_length("organization_deletion_recovery"."cursor") between 1 and 1024)
);
--> statement-breakpoint
CREATE INDEX "organization_deletions_stop_delete_at_idx" ON "organization_deletions" USING btree ("stop_delete_at") WHERE "organization_deletions"."stop_delete_at" is not null;--> statement-breakpoint
CREATE INDEX "organization_deletions_due_erasure_idx" ON "organization_deletions" USING btree ("next_erasure_at","organization_id") WHERE "organization_deletions"."deleted_at" is not null and "organization_deletions"."erased_at" is null;--> statement-breakpoint
CREATE POLICY "organization_deletions_organization_isolation" ON "organization_deletions" AS PERMISSIVE FOR ALL TO public USING (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid or current_setting('app.system_access', true) = 'on') WITH CHECK (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid or current_setting('app.system_access', true) = 'on');
--> statement-breakpoint
ALTER TABLE "organization_deletions" FORCE ROW LEVEL SECURITY;
