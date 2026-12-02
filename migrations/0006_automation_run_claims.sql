-- Expand only: the running version keeps reserving and settling rows. Existing and legacy rows
-- default to a decided execution, so a new claimant resumes them without a quota read.
-- The checks are added NOT VALID to hold the table lock briefly; src/migrate.ts validates each one
-- in its own statement after the Drizzle transaction commits.
SET LOCAL lock_timeout = '2s';
--> statement-breakpoint
ALTER TABLE "automation_runs" DROP CONSTRAINT "automation_runs_status_check";--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "execution_decided" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "lease_token" uuid;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "lease_expires_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "skip_reason" text;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_skip_reason_check" CHECK (("automation_runs"."status" = 'skipped') = ("automation_runs"."skip_reason" is not null) and ("automation_runs"."skip_reason" is null or "automation_runs"."skip_reason" in ('quota.automation-runs-exceeded', 'trigger-expired'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_lease_check" CHECK (("automation_runs"."lease_token" is null) = ("automation_runs"."lease_expires_at" is null)) NOT VALID;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_status_check" CHECK ("automation_runs"."status" in ('pending', 'applied', 'no_op', 'skipped')) NOT VALID;