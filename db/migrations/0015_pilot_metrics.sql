ALTER TYPE "public"."audit_action" ADD VALUE 'settings.update';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'calendar.update';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'template.update';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'baseline.update';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'source.review';--> statement-breakpoint
ALTER TYPE "public"."audit_object_type" ADD VALUE 'source_change';--> statement-breakpoint
CREATE TABLE "pilot_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"approaching_hours" integer DEFAULT 24 NOT NULL,
	"director_days" integer DEFAULT 7 NOT NULL,
	"telegram" boolean DEFAULT true NOT NULL,
	"max" boolean DEFAULT true NOT NULL,
	"monitoring" boolean DEFAULT true NOT NULL,
	"first_month" text,
	"baseline" jsonb
);
--> statement-breakpoint
ALTER TABLE "lot_participation_plans" ADD COLUMN "package_ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lot_tasks" ADD COLUMN "created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lot_tasks" ADD COLUMN "initially_critical" boolean;--> statement-breakpoint
ALTER TABLE "lot_tasks" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "source_changes" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pilot_settings" ADD CONSTRAINT "pilot_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;