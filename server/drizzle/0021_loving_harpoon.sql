CREATE TABLE `watch_progress` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`jellyfin_series_id` text NOT NULL,
	`season` integer NOT NULL,
	`series_title` text NOT NULL,
	`watched` integer NOT NULL,
	`total` integer NOT NULL,
	`external_ids` text,
	`updated_at` text NOT NULL,
	`updated_at_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `watch_progress_series_season_idx` ON `watch_progress` (`jellyfin_series_id`,`season`);--> statement-breakpoint
ALTER TABLE `logs` ADD `season` integer;