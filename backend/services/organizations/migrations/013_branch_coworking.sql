-- Coworking listing profile for salon branches (facilities + consumables).

ALTER TABLE branches
    ADD COLUMN IF NOT EXISTS offers_coworking BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS chair_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cabinet_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS facilities JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS facilities_other TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS consumables JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE branches
    DROP CONSTRAINT IF EXISTS branches_chair_count_chk;
ALTER TABLE branches
    ADD CONSTRAINT branches_chair_count_chk CHECK (chair_count >= 0 AND cabinet_count >= 0);
