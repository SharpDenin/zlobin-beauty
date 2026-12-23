-- Closure retains the salon and its history, but removes it from publication.
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_status_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_status_check
    CHECK (status IN ('active', 'blocked', 'closed'));

-- Checkpoint Booking's result before Marketplace can change the master links
-- that Booking uses to derive it. NULL means Booking still needs to finish.
ALTER TABLE branch_close_jobs ADD COLUMN booking_result JSONB;
