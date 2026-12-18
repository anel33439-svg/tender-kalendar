ALTER TABLE "users" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "working_email" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "yandex_subject" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_yandex_subject_unique" UNIQUE("yandex_subject");