-- What reception needs at check-in: when a guest arrives, and whether the rules were explained.
ALTER TABLE invitations ADD COLUMN arrives_on TEXT;
ALTER TABLE invitations ADD COLUMN explained_at TEXT;

-- What people ask about the rules. The ones without an answer show operations what is missing on
-- the page. There is no link to a guest, and emails and long numbers are masked before we store.
CREATE TABLE rule_questions (
  id          TEXT PRIMARY KEY,
  building_id TEXT NOT NULL REFERENCES buildings (id),
  asked_by    TEXT NOT NULL CHECK (asked_by IN ('guest', 'staff')),
  question    TEXT NOT NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('answered', 'rules_only', 'not_on_the_page')),
  text        TEXT NOT NULL,
  -- [{"section": "Parking", "text": the rule as written on the page}]
  rules       TEXT NOT NULL CHECK (json_valid(rules)),
  created_at  TEXT NOT NULL
) STRICT;
CREATE INDEX rule_questions_by_building ON rule_questions (building_id, created_at);
