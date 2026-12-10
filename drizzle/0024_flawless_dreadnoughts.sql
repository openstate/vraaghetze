CREATE TABLE "social_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"network" text NOT NULL,
	"question_id" text NOT NULL,
	"answer_id" text NOT NULL,
	"text" text NOT NULL,
	"url" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"remote_url" text,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"sent_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "social_outbox_answer_network_unique" UNIQUE("answer_id","network")
);
--> statement-breakpoint
ALTER TABLE "social_outbox" ADD CONSTRAINT "social_outbox_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_outbox" ADD CONSTRAINT "social_outbox_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_outbox_sweep_idx" ON "social_outbox" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "social_outbox_question_id_idx" ON "social_outbox" USING btree ("question_id");