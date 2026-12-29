-- Data model. Triggers, not only code, protect what must never change.

CREATE TABLE buildings (
  id         TEXT PRIMARY KEY,
  rules_url  TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- The page as it was when we read it. We add a row each time the page has changed.
CREATE TABLE rules_snapshots (
  id            TEXT PRIMARY KEY,
  building_id   TEXT NOT NULL REFERENCES buildings (id),
  building_name TEXT NOT NULL,
  source_url    TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  markdown      TEXT NOT NULL,
  fetched_at    TEXT NOT NULL
) STRICT;
CREATE INDEX rules_snapshots_by_building ON rules_snapshots (building_id, fetched_at);

-- A published set of 5 to 8 questions. 'shared' is what every guest gets on the first attempt, so
-- their answers can be compared. 'retake' was made for one guest. A quiz never changes: a newer
-- one takes its place for new guests.
CREATE TABLE quizzes (
  id             TEXT PRIMARY KEY,
  building_id    TEXT NOT NULL REFERENCES buildings (id),
  snapshot_id    TEXT NOT NULL REFERENCES rules_snapshots (id),
  audience       TEXT NOT NULL CHECK (audience IN ('shared', 'retake')),
  strategy       TEXT NOT NULL,
  origin         TEXT NOT NULL CHECK (origin IN ('model', 'mixed', 'template')),
  prompt_version TEXT NOT NULL,
  report         TEXT NOT NULL CHECK (json_valid(report)),
  created_at     TEXT NOT NULL
) STRICT;
CREATE INDEX quizzes_by_building ON quizzes (building_id, audience, created_at);

CREATE TABLE questions (
  id                 TEXT PRIMARY KEY,
  quiz_id            TEXT NOT NULL REFERENCES quizzes (id),
  position           INTEGER NOT NULL CHECK (position BETWEEN 1 AND 8),
  weight             REAL NOT NULL CHECK (weight >= 1),
  kind               TEXT NOT NULL CHECK (kind IN ('single', 'multiple')),
  prompt             TEXT NOT NULL,
  options            TEXT NOT NULL CHECK (json_array_length(options) = 4),
  correct_option_ids TEXT NOT NULL CHECK (json_array_length(correct_option_ids) BETWEEN 1 AND 3),
  section            TEXT NOT NULL,
  -- [{"key": hash of the rule, "text": the rule as written on the page}]
  rules              TEXT NOT NULL CHECK (json_array_length(rules) >= 1),
  origin             TEXT NOT NULL CHECK (origin IN ('model', 'template')),
  UNIQUE (quiz_id, position)
) STRICT;

-- One guest, one stay, one link. guest_ref is a booking reference, never a name or an email.
CREATE TABLE invitations (
  id           TEXT PRIMARY KEY,
  building_id  TEXT NOT NULL REFERENCES buildings (id),
  guest_ref    TEXT NOT NULL,
  token_sha256 TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  UNIQUE (building_id, guest_ref)
) STRICT;

-- One run of one guest through one quiz. A retake is a new row.
CREATE TABLE attempts (
  id            TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL REFERENCES invitations (id),
  quiz_id       TEXT NOT NULL REFERENCES quizzes (id),
  number        INTEGER NOT NULL CHECK (number >= 1),
  started_at    TEXT NOT NULL,
  completed_at  TEXT,
  final_score   REAL CHECK (final_score BETWEEN 0 AND 4),
  pass_score    REAL,
  passed        INTEGER CHECK (passed IN (0, 1)),
  UNIQUE (invitation_id, number),
  CHECK ((completed_at IS NULL) = (final_score IS NULL)),
  CHECK ((completed_at IS NULL) = (passed IS NULL))
) STRICT;
-- A reload or a double click can never open a second attempt.
CREATE UNIQUE INDEX one_open_attempt ON attempts (invitation_id) WHERE completed_at IS NULL;

CREATE TABLE answers (
  attempt_id        TEXT NOT NULL REFERENCES attempts (id),
  question_id       TEXT NOT NULL REFERENCES questions (id),
  picked_option_ids TEXT NOT NULL CHECK (json_array_length(picked_option_ids) >= 1),
  score             REAL NOT NULL CHECK (score BETWEEN 0 AND 4),
  answered_at       TEXT NOT NULL,
  PRIMARY KEY (attempt_id, question_id)
) STRICT;

-- One row per model call, for cost, speed and failures. No prompt text and no guest data.
CREATE TABLE llm_calls (
  id            INTEGER PRIMARY KEY,
  run_id        TEXT NOT NULL,
  purpose       TEXT NOT NULL,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  served_by     TEXT,
  outcome       TEXT NOT NULL,
  http_status   INTEGER,
  latency_ms    INTEGER NOT NULL,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  error         TEXT,
  created_at    TEXT NOT NULL
) STRICT;

-- What each guest got wrong in each finished attempt, costliest first. Operations can read this
-- view with any SQLite client.
CREATE VIEW missed_questions AS
SELECT i.building_id,
       i.guest_ref,
       a.id     AS attempt_id,
       a.number AS attempt_number,
       q.id     AS question_id,
       q.section,
       q.prompt,
       (SELECT group_concat(json_extract(value, '$.text'), ' ') FROM json_each(q.rules)) AS rule_text,
       an.score,
       round((4 - an.score) * q.weight, 4) AS weighted_points_lost,
       an.answered_at
FROM answers an
JOIN attempts a    ON a.id = an.attempt_id AND a.completed_at IS NOT NULL
JOIN invitations i ON i.id = a.invitation_id
JOIN questions q   ON q.id = an.question_id
WHERE an.score < 4
ORDER BY a.completed_at DESC, a.id, weighted_points_lost DESC;

-- ---------------------------------------------------------------------------------------------
-- Immutability
-- ---------------------------------------------------------------------------------------------

CREATE TRIGGER rules_snapshots_no_update BEFORE UPDATE ON rules_snapshots
BEGIN SELECT RAISE(ABORT, 'A rules snapshot never changes'); END;
CREATE TRIGGER rules_snapshots_no_delete BEFORE DELETE ON rules_snapshots
BEGIN SELECT RAISE(ABORT, 'A rules snapshot is never deleted'); END;

CREATE TRIGGER quizzes_no_update BEFORE UPDATE ON quizzes
BEGIN SELECT RAISE(ABORT, 'A published quiz never changes'); END;
CREATE TRIGGER quizzes_no_delete BEFORE DELETE ON quizzes
BEGIN SELECT RAISE(ABORT, 'A published quiz is never deleted'); END;

CREATE TRIGGER questions_not_after_use BEFORE INSERT ON questions
WHEN EXISTS (SELECT 1 FROM attempts WHERE quiz_id = NEW.quiz_id)
BEGIN SELECT RAISE(ABORT, 'A quiz in use gets no new questions'); END;
CREATE TRIGGER questions_no_update BEFORE UPDATE ON questions
BEGIN SELECT RAISE(ABORT, 'A published question never changes'); END;
CREATE TRIGGER questions_no_delete BEFORE DELETE ON questions
BEGIN SELECT RAISE(ABORT, 'A published question is never deleted'); END;

CREATE TRIGGER answers_only_while_open BEFORE INSERT ON answers
WHEN NOT EXISTS (
  SELECT 1 FROM attempts a JOIN questions q ON q.quiz_id = a.quiz_id
  WHERE a.id = NEW.attempt_id AND a.completed_at IS NULL AND q.id = NEW.question_id
)
BEGIN SELECT RAISE(ABORT, 'The attempt is closed or the question belongs to another quiz'); END;
CREATE TRIGGER answers_no_update BEFORE UPDATE ON answers
BEGIN SELECT RAISE(ABORT, 'An answer never changes'); END;
CREATE TRIGGER answers_no_delete BEFORE DELETE ON answers
BEGIN SELECT RAISE(ABORT, 'An answer is never deleted'); END;

-- An open attempt can only be completed. A completed one never changes.
CREATE TRIGGER attempts_only_complete BEFORE UPDATE ON attempts
WHEN OLD.completed_at IS NOT NULL
  OR NEW.completed_at IS NULL
  OR (NEW.id, NEW.invitation_id, NEW.quiz_id, NEW.number, NEW.started_at)
     IS NOT
     (OLD.id, OLD.invitation_id, OLD.quiz_id, OLD.number, OLD.started_at)
BEGIN SELECT RAISE(ABORT, 'A completed attempt never changes'); END;
CREATE TRIGGER attempts_no_delete BEFORE DELETE ON attempts
BEGIN SELECT RAISE(ABORT, 'An attempt is never deleted'); END;
