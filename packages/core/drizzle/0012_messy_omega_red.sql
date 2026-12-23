CREATE TABLE `emb_chunks` (
	`id` integer PRIMARY KEY NOT NULL,
	`embedding` blob NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `transcript_chunks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `emb_chunks_code` (
	`id` integer PRIMARY KEY NOT NULL,
	`code` blob NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `transcript_chunks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `emb_show_transcripts` (
	`id` integer PRIMARY KEY NOT NULL,
	`embedding` blob NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `shows`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `emb_show_transcripts_code` (
	`id` integer PRIMARY KEY NOT NULL,
	`code` blob NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `shows`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `emb_shows` (
	`id` integer PRIMARY KEY NOT NULL,
	`embedding` blob NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `shows`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `emb_shows_code` (
	`id` integer PRIMARY KEY NOT NULL,
	`code` blob NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `shows`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
DROP INDEX IF EXISTS `shows_published_at_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `shows_show_name_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `shows_plays_idx`;--> statement-breakpoint
CREATE INDEX `shows_newest_idx` ON `shows` (`published_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `shows_programme_newest_idx` ON `shows` (`show_name`,`published_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `shows_plays_newest_idx` ON `shows` (`plays`,`published_at`);--> statement-breakpoint
CREATE INDEX `shows_source_id_idx` ON `shows` (`source_id`);--> statement-breakpoint
CREATE INDEX `artworks_source_url_idx` ON `artworks` (`source_url`);