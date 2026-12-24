CREATE TABLE `directions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`color` text NOT NULL,
	`keywords_json` text DEFAULT '[]' NOT NULL,
	`exclude_json` text DEFAULT '[]' NOT NULL,
	`rubric_prompt` text NOT NULL,
	`weight` real NOT NULL,
	`enabled` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `directions_slug_unique` ON `directions` (`slug`);--> statement-breakpoint
CREATE TABLE `highlights` (
	`id` text PRIMARY KEY NOT NULL,
	`paper_id` text NOT NULL,
	`page` integer NOT NULL,
	`rects_json` text NOT NULL,
	`text` text NOT NULL,
	`color` text NOT NULL,
	`annotation` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`paper_id`) REFERENCES `papers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `highlights_by_paper` ON `highlights` (`paper_id`,`page`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`payload_json` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`run_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jobs_schedule` ON `jobs` (`status`,`run_at`);--> statement-breakpoint
CREATE TABLE `notes` (
	`id` text PRIMARY KEY NOT NULL,
	`paper_id` text NOT NULL,
	`title` text NOT NULL,
	`markdown` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`paper_id`) REFERENCES `papers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notes_by_paper` ON `notes` (`paper_id`);--> statement-breakpoint
CREATE TABLE `papers` (
	`id` text PRIMARY KEY NOT NULL,
	`unique_key` text NOT NULL,
	`title` text NOT NULL,
	`authors_json` text DEFAULT '[]' NOT NULL,
	`abstract` text,
	`published_at` text,
	`doi` text,
	`arxiv_id` text,
	`external_url` text NOT NULL,
	`oa_pdf_url` text,
	`citation_count` integer,
	`radar_item_id` text,
	`pdf_status` text DEFAULT 'none' NOT NULL,
	`pdf_path` text,
	`parsed_md_path` text,
	`read_status` text DEFAULT 'unread' NOT NULL,
	`read_progress` real DEFAULT 0 NOT NULL,
	`brief_md` text,
	`transfer_md` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`radar_item_id`) REFERENCES `radar_items`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `papers_uniqueKey_unique` ON `papers` (`unique_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `papers_radarItemId_unique` ON `papers` (`radar_item_id`);--> statement-breakpoint
CREATE TABLE `radar_items` (
	`id` text PRIMARY KEY NOT NULL,
	`unique_key` text NOT NULL,
	`title` text NOT NULL,
	`authors_json` text DEFAULT '[]' NOT NULL,
	`abstract` text,
	`published_at` text,
	`doi` text,
	`arxiv_id` text,
	`external_url` text NOT NULL,
	`oa_pdf_url` text,
	`citation_count` integer,
	`venue_id` text,
	`edition_id` text,
	`ai_score` real,
	`ai_tldr` text,
	`ai_transfer_note` text,
	`matched_direction_ids_json` text DEFAULT '[]' NOT NULL,
	`triage_status` text DEFAULT 'new' NOT NULL,
	`fetched_at` text NOT NULL,
	FOREIGN KEY (`venue_id`) REFERENCES `venues`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`edition_id`) REFERENCES `venue_editions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `radar_items_uniqueKey_unique` ON `radar_items` (`unique_key`);--> statement-breakpoint
CREATE INDEX `radar_priority` ON `radar_items` (`ai_score`,`published_at`);--> statement-breakpoint
CREATE TABLE `research_profile` (
	`id` text PRIMARY KEY DEFAULT 'local' NOT NULL,
	`markdown` text DEFAULT '' NOT NULL,
	`details_json` text DEFAULT '{"researchLines":[],"theories":[],"technologies":[],"preferences":[],"exclusions":[]}' NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `steward_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`tool_name` text,
	`tool_input_json` text,
	`tool_result_json` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `messages_history` ON `steward_messages` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `venue_editions` (
	`id` text PRIMARY KEY NOT NULL,
	`venue_id` text NOT NULL,
	`year` integer NOT NULL,
	`label` text NOT NULL,
	`source_uri` text,
	`status` text DEFAULT 'idle' NOT NULL,
	`paper_count` integer DEFAULT 0 NOT NULL,
	`last_synced_at` text,
	`last_error` text,
	FOREIGN KEY (`venue_id`) REFERENCES `venues`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `edition_label` ON `venue_editions` (`venue_id`,`year`,`label`);--> statement-breakpoint
CREATE TABLE `venues` (
	`id` text PRIMARY KEY NOT NULL,
	`abbr` text NOT NULL,
	`full_name` text NOT NULL,
	`kind` text NOT NULL,
	`rank_system` text NOT NULL,
	`rank_value` text,
	`connector_type` text NOT NULL,
	`connector_config_json` text NOT NULL,
	`home_url` text,
	`logo_path` text,
	`enabled` integer DEFAULT true NOT NULL,
	`managed_by` text DEFAULT 'user' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `venues_abbr_unique` ON `venues` (`abbr`);
--> statement-breakpoint
CREATE VIRTUAL TABLE papers_fts USING fts5(id UNINDEXED, title, authors_json, abstract, doi);
--> statement-breakpoint
CREATE TRIGGER papers_insert AFTER INSERT ON papers BEGIN
  INSERT INTO papers_fts VALUES (new.id, new.title, new.authors_json, new.abstract, new.doi);
END;
--> statement-breakpoint
CREATE TRIGGER papers_delete AFTER DELETE ON papers BEGIN
  DELETE FROM papers_fts WHERE id = old.id;
END;
--> statement-breakpoint
CREATE TRIGGER papers_update AFTER UPDATE OF title, authors_json, abstract, doi ON papers BEGIN
  UPDATE papers_fts SET title = new.title, authors_json = new.authors_json, abstract = new.abstract, doi = new.doi WHERE id = old.id;
END;
--> statement-breakpoint
CREATE VIRTUAL TABLE radar_items_fts USING fts5(id UNINDEXED, title, authors_json, abstract, doi);
--> statement-breakpoint
CREATE TRIGGER radar_items_insert AFTER INSERT ON radar_items BEGIN
  INSERT INTO radar_items_fts VALUES (new.id, new.title, new.authors_json, new.abstract, new.doi);
END;
--> statement-breakpoint
CREATE TRIGGER radar_items_delete AFTER DELETE ON radar_items BEGIN
  DELETE FROM radar_items_fts WHERE id = old.id;
END;
--> statement-breakpoint
CREATE TRIGGER radar_items_update AFTER UPDATE OF title, authors_json, abstract, doi ON radar_items BEGIN
  UPDATE radar_items_fts SET title = new.title, authors_json = new.authors_json, abstract = new.abstract, doi = new.doi WHERE id = old.id;
END;
