CREATE TABLE "manual_price_refreshes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_fetch_lock" (
	"id" text PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "manual_price_refreshes_user_requested_idx" ON "manual_price_refreshes" USING btree ("user_id","requested_at");--> statement-breakpoint
CREATE INDEX "manual_price_refreshes_requested_idx" ON "manual_price_refreshes" USING btree ("requested_at");