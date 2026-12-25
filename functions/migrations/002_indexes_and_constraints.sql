-- Migration 002: Add indexes supporting indexed cleanup of auth_rate_limits and password_resets
-- Safe & idempotent on production D1 (no table rebuild, zero data modification).

CREATE INDEX IF NOT EXISTS idx_resets_expires ON password_resets(expires_at);
CREATE INDEX IF NOT EXISTS idx_resets_used ON password_resets(used);
CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON auth_rate_limits(window_start, locked_until);
