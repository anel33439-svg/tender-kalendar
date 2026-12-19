CREATE TABLE "source_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"snapshot_id" uuid,
	"kind" varchar NOT NULL,
	"severity" varchar NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"queued_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	CONSTRAINT "source_events_snapshot_id_unique" UNIQUE("snapshot_id")
);
--> statement-breakpoint
CREATE TABLE "source_monitoring" (
	"organization_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"last_window" timestamp with time zone,
	CONSTRAINT "source_monitoring_organization_id_notice_id_unique" UNIQUE("organization_id","notice_id")
);
--> statement-breakpoint
CREATE TABLE "worker_health" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "source_events" ADD CONSTRAINT "event_notice_fk" FOREIGN KEY ("organization_id","notice_id") REFERENCES "public"."tender_notices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_events" ADD CONSTRAINT "event_snapshot_fk" FOREIGN KEY ("organization_id","notice_id","snapshot_id") REFERENCES "public"."source_snapshots"("organization_id","notice_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_monitoring" ADD CONSTRAINT "monitor_notice_fk" FOREIGN KEY ("organization_id","notice_id") REFERENCES "public"."tender_notices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_health" ADD CONSTRAINT "worker_health_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "one_open_stale_event" ON "source_events" USING btree ("organization_id","notice_id") WHERE "source_events"."kind" = 'source.stale' and "source_events"."closed_at" is null;