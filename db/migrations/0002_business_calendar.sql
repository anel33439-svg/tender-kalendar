CREATE TABLE "business_calendar_days" (
	"organization_id" uuid NOT NULL,
	"date" date NOT NULL,
	"is_business_day" boolean NOT NULL,
	"source" text NOT NULL,
	"verified_at" timestamp with time zone,
	CONSTRAINT "business_calendar_days_organization_id_date_pk" PRIMARY KEY("organization_id","date")
);
--> statement-breakpoint
ALTER TABLE "business_calendar_days" ADD CONSTRAINT "business_calendar_days_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;