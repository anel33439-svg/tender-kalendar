CREATE TYPE "public"."audit_action" AS ENUM('lot.update', 'organization.rename');--> statement-breakpoint
CREATE TYPE "public"."audit_object_type" AS ENUM('lot', 'organization');--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "action" SET DATA TYPE "public"."audit_action" USING "action"::"public"."audit_action";--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "object_type" SET DATA TYPE "public"."audit_object_type" USING "object_type"::"public"."audit_object_type";--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "object_id" SET DATA TYPE uuid USING "object_id"::uuid;
