CREATE TABLE `entity_external_ids` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity_id` integer NOT NULL,
	`category` text NOT NULL,
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	FOREIGN KEY (`entity_id`) REFERENCES `entities`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `entity_external_ids_category_provider_external_id_idx` ON `entity_external_ids` (`category`,`provider`,`external_id`);--> statement-breakpoint
CREATE TABLE `pending_watches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`event_key` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`year` integer,
	`season` integer,
	`episode_count` integer,
	`external_ids` text,
	`jellyfin_item_id` text,
	`jellyfin_series_id` text,
	`poster_filename` text,
	`watched_at` text NOT NULL,
	`backfill` integer DEFAULT false NOT NULL,
	`already_logged` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`entity_id` integer,
	`log_id` integer,
	`created_at` text NOT NULL,
	`resolved_at` text,
	FOREIGN KEY (`entity_id`) REFERENCES `entities`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`log_id`) REFERENCES `logs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pending_watches_event_key_unique` ON `pending_watches` (`event_key`);--> statement-breakpoint
CREATE INDEX `pending_watches_status_backfill_idx` ON `pending_watches` (`status`,`backfill`);--> statement-breakpoint
CREATE TABLE `plugin_reports` (
	`token_id` integer PRIMARY KEY NOT NULL,
	`outbox_queued` integer NOT NULL,
	`dead_letters` integer NOT NULL,
	`last_error` text,
	`reported_at` text NOT NULL,
	FOREIGN KEY (`token_id`) REFERENCES `device_tokens`(`id`) ON UPDATE no action ON DELETE cascade
);
