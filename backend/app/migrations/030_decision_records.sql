-- Decision Memory: stores one row per decision per meeting.
-- Written in the background after notes generation completes.
-- Deletion is cascaded from meetings so no orphan cleanup needed.
-- Full-text search uses a GIN index on a pre-computed tsvector column.

CREATE TABLE IF NOT EXISTS decision_records (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    meeting_id      TEXT NOT NULL,
    title           TEXT NOT NULL,
    content         TEXT NOT NULL DEFAULT '',
    rationale       TEXT NOT NULL DEFAULT '',
    evidence        TEXT NOT NULL DEFAULT '',
    meeting_type    TEXT NOT NULL DEFAULT 'general',
    confidence      FLOAT NOT NULL DEFAULT 0.8,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- tsvector column for GIN-indexed full-text search
    -- Updated automatically by trigger below
    search_vector   TSVECTOR
);

-- Fast lookup by meeting (used to delete-before-reinsert on re-generation)
CREATE INDEX IF NOT EXISTS idx_decision_records_meeting
    ON decision_records (meeting_id);

-- GIN index for full-text search (O(log n) at millions of rows)
CREATE INDEX IF NOT EXISTS idx_decision_records_fts
    ON decision_records USING GIN (search_vector);

-- Trigger to keep search_vector up to date on insert/update
CREATE OR REPLACE FUNCTION decision_records_search_vector_update()
RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector :=
        setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(NEW.rationale, '')), 'B') ||
        setweight(to_tsvector('english', coalesce(NEW.content, '')), 'C') ||
        setweight(to_tsvector('english', coalesce(NEW.evidence, '')), 'D');
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trig_decision_records_fts ON decision_records;
CREATE TRIGGER trig_decision_records_fts
    BEFORE INSERT OR UPDATE ON decision_records
    FOR EACH ROW EXECUTE FUNCTION decision_records_search_vector_update();
