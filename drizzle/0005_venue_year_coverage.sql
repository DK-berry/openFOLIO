CREATE TABLE IF NOT EXISTS `venue_year_coverage` (
	`venue_id` text NOT NULL,
	`year` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`years_covered` text DEFAULT '' NOT NULL,
	`total_scanned` integer DEFAULT 0 NOT NULL,
	`matched_count` integer DEFAULT 0 NOT NULL,
	`provider_used` text,
	`last_scanned_at` text,
	`last_error` text,
	`evidence_version` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`venue_id`, `year`),
	FOREIGN KEY (`venue_id`) REFERENCES `venues`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `venue_coverage_legacy` (
	`venue_id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`years_covered` text DEFAULT '' NOT NULL,
	`total_scanned` integer DEFAULT 0 NOT NULL,
	`matched_count` integer DEFAULT 0 NOT NULL,
	`provider_used` text,
	`last_scanned_at` text,
	`last_error` text,
	`updated_at` text NOT NULL,
	`preserved_at` text NOT NULL,
	FOREIGN KEY (`venue_id`) REFERENCES `venues`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT OR IGNORE INTO `venue_coverage_legacy` (
	`venue_id`, `status`, `years_covered`, `total_scanned`, `matched_count`,
	`provider_used`, `last_scanned_at`, `last_error`, `updated_at`, `preserved_at`
)
SELECT
	`venue_id`, `status`, `years_covered`, `total_scanned`, `matched_count`,
	`provider_used`, `last_scanned_at`, `last_error`, `updated_at`,
	strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM `venue_coverage`;
