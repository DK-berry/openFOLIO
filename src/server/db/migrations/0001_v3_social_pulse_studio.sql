CREATE TABLE `pulse_items` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`external_id` text NOT NULL,
	`day` text NOT NULL,
	`canonical_key` text NOT NULL,
	`title` text NOT NULL,
	`summary_zh` text,
	`url` text NOT NULL,
	`published_at` text,
	`observed_at` text NOT NULL,
	`evidence_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pulse_daily` ON `pulse_items` (`source`,`external_id`,`day`);--> statement-breakpoint
CREATE INDEX `pulse_day_key` ON `pulse_items` (`day`,`canonical_key`);--> statement-breakpoint
CREATE TABLE `radar_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`radar_item_id` text NOT NULL,
	`stream` text NOT NULL,
	`day` text NOT NULL,
	`publication_date` text,
	`score` real NOT NULL,
	`recommend_reason` text NOT NULL,
	`direction_ids_json` text DEFAULT '[]' NOT NULL,
	`scholar_ids_json` text DEFAULT '[]' NOT NULL,
	`classic` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`radar_item_id`) REFERENCES `radar_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `entry_once` ON `radar_entries` (`stream`,`radar_item_id`);--> statement-breakpoint
CREATE INDEX `entry_day` ON `radar_entries` (`stream`,`day`,`score`);--> statement-breakpoint
CREATE TABLE `scholars` (
	`id` text PRIMARY KEY NOT NULL,
	`open_alex_id` text NOT NULL,
	`display_name` text NOT NULL,
	`display_name_zh` text,
	`orcid` text,
	`affiliation` text,
	`h_index` integer,
	`works_count` integer,
	`cited_by_count` integer,
	`topics_json` text DEFAULT '[]' NOT NULL,
	`group` text DEFAULT 'primary' NOT NULL,
	`followed_at` text,
	`last_synced_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scholars_openAlexId_unique` ON `scholars` (`open_alex_id`);--> statement-breakpoint
CREATE INDEX `scholars_follow` ON `scholars` (`followed_at`);--> statement-breakpoint
CREATE TABLE `v3_cache` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `highlights` ADD `kind` text DEFAULT 'text' NOT NULL;--> statement-breakpoint
ALTER TABLE `highlights` ADD `image_path` text;