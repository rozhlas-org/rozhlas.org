DROP INDEX IF EXISTS `recommendations_published_created_idx`;--> statement-breakpoint
ALTER TABLE `recommendations` ADD `position` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `recommendations_published_pos_idx` ON `recommendations` (`published`,`position`);--> statement-breakpoint
-- Until now the newest went first: that's the order to start from.
UPDATE `recommendations` SET `position` = r.n
FROM (SELECT id, row_number() OVER (ORDER BY created_at DESC, id DESC) AS n FROM `recommendations`) AS r
WHERE r.id = `recommendations`.`id`;
