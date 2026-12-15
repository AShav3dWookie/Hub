CREATE TABLE `todo_picks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`fired_on` text NOT NULL,
	`item_id` integer NOT NULL,
	`outcome` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `todo_picks_fired_on_item_id_idx` ON `todo_picks` (`fired_on`,`item_id`);