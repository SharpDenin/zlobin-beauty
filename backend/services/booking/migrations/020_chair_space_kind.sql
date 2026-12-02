-- Workspace kind (chair/place vs cabinet) and photos for marketplace listings.

ALTER TABLE salon_chairs
    ADD COLUMN IF NOT EXISTS space_kind TEXT NOT NULL DEFAULT 'chair',
    ADD COLUMN IF NOT EXISTS photo_media_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE salon_chairs DROP CONSTRAINT IF EXISTS salon_chairs_space_kind_chk;
ALTER TABLE salon_chairs
    ADD CONSTRAINT salon_chairs_space_kind_chk CHECK (space_kind IN ('chair', 'cabinet'));

CREATE INDEX IF NOT EXISTS salon_chairs_space_kind_idx
    ON salon_chairs(space_kind)
    WHERE listed_for_rent AND status = 'active';
