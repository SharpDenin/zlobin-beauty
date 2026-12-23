-- The preference is tied to the exact composition the client last saw.
ALTER TABLE color_formulas ADD COLUMN IF NOT EXISTS repeat_requested BOOLEAN NOT NULL DEFAULT FALSE;
