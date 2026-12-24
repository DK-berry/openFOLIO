CREATE TABLE `news_interactions` (
	`id` text PRIMARY KEY NOT NULL,
	`news_item_id` text NOT NULL,
	`category` text NOT NULL,
	`keywords_json` text DEFAULT '[]' NOT NULL,
	`source_name` text NOT NULL,
	`action` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`news_item_id`) REFERENCES `news_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `news_interactions_item_idx` ON `news_interactions` (`news_item_id`);--> statement-breakpoint
CREATE INDEX `news_interactions_created_idx` ON `news_interactions` (`created_at`);--> statement-breakpoint
CREATE TABLE `venue_coverage` (
	`venue_id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`years_covered` text DEFAULT '' NOT NULL,
	`total_scanned` integer DEFAULT 0 NOT NULL,
	`matched_count` integer DEFAULT 0 NOT NULL,
	`provider_used` text,
	`last_scanned_at` text,
	`last_error` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`venue_id`) REFERENCES `venues`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `news_items` ADD `first_seen_at` text;--> statement-breakpoint
ALTER TABLE `news_items` ADD `batch_slot` text;--> statement-breakpoint
ALTER TABLE `papers` ADD `direction_ids_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
-- Copy existing matches only once so clearing a saved paper's directions persists.
UPDATE papers AS p SET direction_ids_json = r.matched_direction_ids_json
FROM radar_items AS r
WHERE p.radar_item_id = r.id AND p.direction_ids_json = '[]'
  AND json_valid(r.matched_direction_ids_json) AND json_type(r.matched_direction_ids_json) = 'array';
