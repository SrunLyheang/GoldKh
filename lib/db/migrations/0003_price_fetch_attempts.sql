CREATE TYPE "public"."price_fetch_kind" AS ENUM('daily', 'manual');--> statement-breakpoint
CREATE TABLE "price_fetch_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "price_fetch_kind" NOT NULL,
	"source" text NOT NULL,
	"ok" boolean NOT NULL,
	"error" text,
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL
);
