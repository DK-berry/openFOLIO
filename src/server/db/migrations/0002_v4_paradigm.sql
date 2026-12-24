CREATE TABLE `news_items` (
	`id` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`category` text NOT NULL,
	`headline_zh` text NOT NULL,
	`summary_zh` text,
	`source_name` text NOT NULL,
	`source_url` text NOT NULL,
	`published_at` text,
	`rank` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `news_day_url` ON `news_items` (`day`,`source_url`);--> statement-breakpoint
CREATE INDEX `news_day_rank` ON `news_items` (`day`,`rank`);--> statement-breakpoint
CREATE TABLE `paper_matrix_rows` (
	`id` text PRIMARY KEY NOT NULL,
	`paper_id` text NOT NULL,
	`direction_id` text,
	`problem_zh` text DEFAULT '' NOT NULL,
	`theory_anchor` text DEFAULT '' NOT NULL,
	`method_zh` text DEFAULT '' NOT NULL,
	`dataset_eval` text DEFAULT '' NOT NULL,
	`limitation_zh` text DEFAULT '' NOT NULL,
	`research_gap_zh` text DEFAULT '' NOT NULL,
	`mode` text DEFAULT 'llm' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`paper_id`) REFERENCES `papers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`direction_id`) REFERENCES `directions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `matrix_paper_once` ON `paper_matrix_rows` (`paper_id`);--> statement-breakpoint
CREATE TABLE `scholar_edges` (
	`id` text PRIMARY KEY NOT NULL,
	`source_scholar_id` text NOT NULL,
	`target_scholar_id` text NOT NULL,
	`weight` integer DEFAULT 1 NOT NULL,
	`shared_works_json` text DEFAULT '[]' NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`source_scholar_id`) REFERENCES `scholars`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_scholar_id`) REFERENCES `scholars`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scholar_edge_pair` ON `scholar_edges` (`source_scholar_id`,`target_scholar_id`);--> statement-breakpoint
ALTER TABLE `radar_items` ADD `author_profiles_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `radar_items` ADD `venue_full_name` text;--> statement-breakpoint
ALTER TABLE `radar_items` ADD `venue_tier` text;--> statement-breakpoint
ALTER TABLE `scholars` ADD `homepage_url` text;--> statement-breakpoint
ALTER TABLE `scholars` ADD `google_scholar_url` text;--> statement-breakpoint
ALTER TABLE `scholars` ADD `dblp_url` text;--> statement-breakpoint
ALTER TABLE `scholars` ADD `links_checked_at` text;