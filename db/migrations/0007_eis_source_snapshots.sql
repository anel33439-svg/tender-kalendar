CREATE TYPE "public"."source_change_field" AS ENUM('title', 'customerName', 'sourceUrl', 'law', 'procedure', 'platform', 'platformUrl', 'documentLinks', 'changeMarker', 'cancelled', 'lotNumber', 'submissionAt', 'procedureAt', 'bidSecurityAt', 'contractSecurityAt', 'contractSigningAt', 'bidSecurity', 'contractSecurity', 'lotPresent');--> statement-breakpoint
CREATE TYPE "public"."source_change_review_state" AS ENUM('review_required', 'reviewed');--> statement-breakpoint
CREATE TYPE "public"."source_error_code" AS ENUM('invalid_payload', 'not_found', 'unavailable', 'rate_limited', 'denied');--> statement-breakpoint
CREATE TABLE "eis_source_checks" (
	"organization_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"current_snapshot_id" uuid,
	"last_attempted_at" timestamp with time zone NOT NULL,
	"last_successful_at" timestamp with time zone,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_error_code" "source_error_code",
	CONSTRAINT "eis_source_checks_organization_notice_uq" UNIQUE("organization_id","notice_id")
);
--> statement-breakpoint
CREATE TABLE "source_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"lot_id" uuid,
	"source_lot_id" varchar(128),
	"fingerprint" varchar(64) NOT NULL,
	"field" "source_change_field" NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"detected_at" timestamp with time zone NOT NULL,
	"affected_task_ids" uuid[] NOT NULL,
	"review_state" "source_change_review_state" DEFAULT 'review_required' NOT NULL,
	CONSTRAINT "source_changes_snapshot_fingerprint_uq" UNIQUE("snapshot_id","fingerprint")
);
--> statement-breakpoint
CREATE TABLE "source_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"provider_snapshot_id" varchar(128) NOT NULL,
	"content_hash" varchar(64) NOT NULL,
	"payload" jsonb NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "source_snapshots_organization_notice_id_uq" UNIQUE("organization_id","notice_id","id"),
	CONSTRAINT "source_snapshots_provider_snapshot_uq" UNIQUE("organization_id","notice_id","provider_snapshot_id")
);
--> statement-breakpoint
ALTER TABLE "tender_lots" ADD COLUMN "source_lot_id" varchar(128);--> statement-breakpoint
ALTER TABLE "eis_source_checks" ADD CONSTRAINT "eis_source_checks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eis_source_checks" ADD CONSTRAINT "eis_source_checks_organization_notice_fk" FOREIGN KEY ("organization_id","notice_id") REFERENCES "public"."tender_notices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eis_source_checks" ADD CONSTRAINT "eis_source_checks_current_snapshot_fk" FOREIGN KEY ("organization_id","notice_id","current_snapshot_id") REFERENCES "public"."source_snapshots"("organization_id","notice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_changes" ADD CONSTRAINT "source_changes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_changes" ADD CONSTRAINT "source_changes_organization_snapshot_fk" FOREIGN KEY ("organization_id","notice_id","snapshot_id") REFERENCES "public"."source_snapshots"("organization_id","notice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_changes" ADD CONSTRAINT "source_changes_organization_lot_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."tender_lots"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_snapshots" ADD CONSTRAINT "source_snapshots_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_snapshots" ADD CONSTRAINT "source_snapshots_organization_notice_fk" FOREIGN KEY ("organization_id","notice_id") REFERENCES "public"."tender_notices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_changes_organization_notice_detected_idx" ON "source_changes" USING btree ("organization_id","notice_id","detected_at");--> statement-breakpoint
ALTER TABLE "tender_lots" ADD CONSTRAINT "tender_lots_notice_source_lot_uq" UNIQUE("organization_id","notice_id","source_lot_id");