ALTER TABLE appointments
    ADD COLUMN IF NOT EXISTS booked_for_note TEXT NOT NULL DEFAULT '';
