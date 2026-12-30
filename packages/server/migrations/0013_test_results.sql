CREATE TABLE "test_results" (
	"project_id" uuid NOT NULL,
	"step" text NOT NULL,
	"tests" json NOT NULL,
	"fingerprints" json NOT NULL,
	"ran_at" timestamp with time zone NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "test_results_project_id_step_pk" PRIMARY KEY("project_id","step")
);
--> statement-breakpoint
ALTER TABLE "test_results" ADD CONSTRAINT "test_results_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;