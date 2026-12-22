-- Keep all existing leads if duplicate submission_id values already exist:
-- preserve the earliest row's submission_id and clear it on later duplicates
-- so the unique index can be created without deleting any data.
UPDATE leads
SET submission_id = NULL
WHERE submission_id IS NOT NULL
  AND id NOT IN (
    SELECT MIN(id)
    FROM leads
    WHERE submission_id IS NOT NULL
    GROUP BY submission_id
  );

-- Enforce unique submission_id for idempotent enquiry submissions across retries
-- and multiple server copies. Rows without submission_id remain allowed.
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
  ON leads (submission_id)
  WHERE submission_id IS NOT NULL;

-- Track thank-you email delivery state so retries after a mail failure can
-- send the email once without sending duplicates across concurrent requests.
-- Existing rows default to 'sent' so historical leads are never re-emailed.
ALTER TABLE leads
  ADD COLUMN welcome_status TEXT NOT NULL DEFAULT 'sent'
  CHECK (welcome_status IN ('pending', 'sending', 'sent'));
