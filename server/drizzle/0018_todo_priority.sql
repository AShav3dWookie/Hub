ALTER TABLE `list_items` ADD `priority` text DEFAULT 'medium' NOT NULL;--> statement-breakpoint

-- The to-do kind's main list (LIST_KIND_CONFIG.todo), as 0012 seeded shopping's. The insert
-- trigger gives it a row_seq, so it reaches existing devices through the change feed. Existing
-- items are untouched (ADD COLUMN writes no rows) and devices read their missing priority as the
-- default, which is what the column holds for them too.
INSERT INTO `lists` (`kind`, `name`, `normalized_name`, `is_default`, `created_at`, `updated_at`)
  SELECT 'todo', 'To-do', 'to-do', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE NOT EXISTS (SELECT 1 FROM `lists` WHERE `kind` = 'todo' AND `is_default` = 1);
