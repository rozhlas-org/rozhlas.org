CREATE TABLE `show_plays` (
	`hour` integer NOT NULL,
	`show_id` integer NOT NULL,
	`plays` integer NOT NULL,
	PRIMARY KEY(`hour`, `show_id`),
	FOREIGN KEY (`show_id`) REFERENCES `shows`(`id`) ON UPDATE no action ON DELETE cascade
);
