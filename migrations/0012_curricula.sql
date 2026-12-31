-- Curricula: a learner's own choice of courses to recall together (src/curricula.ts, src/recall.ts).
-- Everything here is added beside what exists, so the Worker before this one keeps working on the new schema.

CREATE TABLE curricula (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,           -- the username, '' for the admin account, as in 0010
  name TEXT,                     -- NULL until the learner names it; it is then shown by its courses
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX curricula_owner ON curricula(owner, created_at);

-- Course ids, not topics: topics are rebuilt by the embedding job. A deleted course leaves every curriculum.
CREATE TABLE curriculum_courses (
  curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  PRIMARY KEY (curriculum_id, course_id)
);
CREATE INDEX curriculum_courses_course ON curriculum_courses(course_id);

-- What daily recall draws from: a curriculum, or NULL for the courses with in_recall on.
ALTER TABLE learners ADD COLUMN curriculum_id TEXT REFERENCES curricula(id) ON DELETE SET NULL;

-- A session over several courses is one row per course, tied together by group_id, each holding its own course's
-- questions. So deleting a course takes only that course's part, and a Worker that doesn't know about groups sees
-- ordinary one-course sessions. `title` is the name the group was started under. Both are NULL otherwise.
ALTER TABLE recall_sessions ADD COLUMN group_id TEXT;
ALTER TABLE recall_sessions ADD COLUMN title TEXT;

-- 1 once the learner has answered or skipped the last open question of the day's set. A change of source leaves that day alone.
ALTER TABLE learner_days ADD COLUMN recall_done INTEGER NOT NULL DEFAULT 0;
