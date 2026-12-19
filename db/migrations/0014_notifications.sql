CREATE TABLE "notification_deliveries" (
	"organization_id" uuid NOT NULL,
	"event_id" varchar(180) NOT NULL,
	"recipient_id" uuid NOT NULL,
	"channel" varchar NOT NULL,
	"status" varchar NOT NULL,
	"attempts" integer NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"external_id" varchar(256),
	"error" varchar,
	CONSTRAINT "notification_deliveries_organization_id_event_id_recipient_id_channel_pk" PRIMARY KEY("organization_id","event_id","recipient_id","channel")
);
--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_organization_id_recipient_id_organization_members_organization_id_user_id_fk" FOREIGN KEY ("organization_id","recipient_id") REFERENCES "public"."organization_members"("organization_id","user_id") ON DELETE cascade ON UPDATE no action;