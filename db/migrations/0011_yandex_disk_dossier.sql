ALTER TYPE "public"."audit_action" ADD VALUE 'disk.connect';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'disk.disconnect';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'disk.base_update';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'document.update';--> statement-breakpoint
ALTER TYPE "public"."audit_object_type" ADD VALUE 'disk_connection';--> statement-breakpoint
ALTER TYPE "public"."audit_object_type" ADD VALUE 'document';--> statement-breakpoint
CREATE TABLE "yandex_disk_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"device_id" varchar(50) NOT NULL,
	"base_path" varchar(1024),
	"scopes" text[] NOT NULL,
	"access_ciphertext" text NOT NULL,
	"refresh_ciphertext" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refreshed_at" timestamp with time zone,
	"disconnect_pending" boolean DEFAULT false NOT NULL,
	CONSTRAINT "yandex_disk_connections_organization_uq" UNIQUE("organization_id"),
	CONSTRAINT "yandex_disk_connections_scopes_check" CHECK ("yandex_disk_connections"."scopes" = ARRAY['cloud_api:disk.read', 'cloud_api:disk.write']::text[])
);
--> statement-breakpoint
ALTER TABLE "dossier_documents" ADD COLUMN "disk_path" varchar(1024);--> statement-breakpoint
ALTER TABLE "dossier_documents" ADD COLUMN "disk_resource_id" varchar(255);--> statement-breakpoint
ALTER TABLE "lot_required_documents" ADD COLUMN "disk_path" varchar(1024);--> statement-breakpoint
ALTER TABLE "lot_required_documents" ADD COLUMN "disk_resource_id" varchar(255);--> statement-breakpoint
ALTER TABLE "yandex_disk_connections" ADD CONSTRAINT "yandex_disk_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;