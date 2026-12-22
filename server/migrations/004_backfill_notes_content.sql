-- Recover existing note text left NULL when 003_notes_content.sql ran
-- `WHERE content IS NOT NULL` instead of `WHERE content IS NULL`.
-- Only backfill rows where `content` is still NULL so newer notes are not overwritten.
UPDATE notes SET content = body WHERE content IS NULL;
