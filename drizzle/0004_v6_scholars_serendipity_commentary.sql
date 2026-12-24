CREATE TABLE IF NOT EXISTS `daily_serendipity` (
	`day` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`authors_json` text DEFAULT '[]' NOT NULL,
	`venue` text DEFAULT '' NOT NULL,
	`year` integer,
	`discipline` text NOT NULL,
	`external_url` text NOT NULL,
	`doi` text,
	`abstract` text DEFAULT '' NOT NULL,
	`why_read_zh` text NOT NULL,
	`cross_domain_insight_zh` text NOT NULL,
	`sharp_take_zh` text NOT NULL,
	`saved_paper_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`saved_paper_id`) REFERENCES `papers`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `deleted_scholars` (
	`open_alex_id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE `news_items` ADD `commentary_zh` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `news_items` ADD `news_kind` text DEFAULT 'industry' NOT NULL;--> statement-breakpoint
ALTER TABLE `news_items` ADD `conference_tag` text;--> statement-breakpoint
ALTER TABLE `scholars` ADD `manual_fields_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `scholars` ADD `bio` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `scholars` ADD `source` text DEFAULT 'preset' NOT NULL;--> statement-breakpoint
ALTER TABLE `scholars` ADD `github_url` text;
--> statement-breakpoint
-- Prior to 0004 the only non-seeded rows were OpenAlex imports.
-- The startup reconciliation identifies existing presets by their OpenAlex IDs.
UPDATE scholars SET source = 'openalex';
--> statement-breakpoint
-- The legacy seed writer supplies display_name_zh but omits V6 fields.
CREATE TRIGGER IF NOT EXISTS protect_seed_affiliation AFTER INSERT ON scholars
WHEN NEW.source = 'preset' AND NEW.display_name_zh IS NOT NULL AND NEW.manual_fields_json = '[]'
BEGIN
  UPDATE scholars SET manual_fields_json = (
    SELECT json_group_array(key) FROM json_each(json_object(
      'institution', NEW.affiliation, 'homepageUrl', NEW.homepage_url,
      'googleScholarUrl', NEW.google_scholar_url, 'orcid', NEW.orcid
    )) WHERE value IS NOT NULL
  ) WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS preserve_edited_category BEFORE UPDATE OF display_name_zh ON scholars
WHEN NEW."group" <> OLD."group" AND EXISTS (
  SELECT 1 FROM json_each(OLD.manual_fields_json) WHERE value = 'category'
)
BEGIN
  SELECT RAISE(IGNORE);
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS skip_deleted_preset BEFORE INSERT ON scholars
WHEN NEW.source = 'preset' AND EXISTS (
  SELECT 1 FROM deleted_scholars WHERE open_alex_id = NEW.open_alex_id
)
BEGIN
  SELECT RAISE(IGNORE);
END;
