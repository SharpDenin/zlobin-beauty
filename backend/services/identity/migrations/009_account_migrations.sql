-- Paid social-account migration requests (mock payment).
-- Draft master users are created with migrate+{id}@salon-x.internal emails.

CREATE TABLE IF NOT EXISTS account_migrations (
    id UUID PRIMARY KEY,
    status TEXT NOT NULL
        CHECK (status IN ('paid', 'in_progress', 'ready_for_claim', 'claimed', 'cancelled')),
    source_url TEXT NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    amount_rub INT NOT NULL DEFAULT 500,
    draft_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    claim_token_hash TEXT,
    claim_token_expires_at TIMESTAMPTZ,
    claim_url TEXT,
    admin_notes TEXT NOT NULL DEFAULT '',
    started_by UUID REFERENCES users(id) ON DELETE SET NULL,
    handed_off_by UUID REFERENCES users(id) ON DELETE SET NULL,
    claimed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS account_migrations_status_idx
    ON account_migrations(status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS account_migrations_draft_user_uidx
    ON account_migrations(draft_user_id);

CREATE UNIQUE INDEX IF NOT EXISTS account_migrations_claim_hash_uidx
    ON account_migrations(claim_token_hash)
    WHERE claim_token_hash IS NOT NULL;
