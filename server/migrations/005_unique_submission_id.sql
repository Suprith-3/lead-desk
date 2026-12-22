-- Enforce unique submission_id for idempotent enquiry submissions across retries
-- and multiple server copies. Existing leads and rows without submission_id are kept.
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
  ON leads (submission_id)
  WHERE submission_id IS NOT NULL;
