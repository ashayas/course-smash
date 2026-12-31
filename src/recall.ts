// Daily recall: what the Today screen shows, and what happens when a recall question is answered.
//
// - A recall item is one subtopic of one passed module of a learner's course, with an FSRS schedule (src/fsrs.ts).
//   Items are made the first time the learner's Today is read after a module is passed.
// - The day's set is built once per learner per day: due items (most overdue first, at most 4 a course),
//   up to three unanswered questions from courses in progress, then items that aren't due yet.
// - The question for an item is a bank question on that subtopic the learner hasn't had. When the bank has
//   run out, it is the question they answered longest ago. No model writes anything here.
// - Multiple choice is graded by the key. Short answers are graded as in a course (Clef, then gpt-oss).
// - The day's set draws from one source: all the learner's courses, less any taken out, or one curriculum
//   (src/curricula.ts).
// - A session is questions from the passed modules of one course ("Recall this course") or of several (a
//   curriculum, or courses just picked), outside the day's set (recall_sessions). It is graded, scheduled and
//   counted toward the day the same way.
import { type Answer, type BankQuestion, AnswerError, SCORE, answerQuestion, catalogCards, concept, deleteCourse, gradeShort, listCourses, placeOptions, privateBankId, shuffled } from "./agent";
import { type CurriculumChange, type Source, allCourses, checkCourses, courseGroups, createCurriculum, dailySource, deleteCurriculum, findCurriculum, grouped, labelFor, leaveDailySource, loadCurricula, setDailySource, updateCurriculum } from "./curricula";
import { DAY_MS, type Learner, countDay, currentDay, getLearner, localDay, ownerKey, recordAnswer, saveSettings, setRecallSkipped, settingsView, streakView } from "./days";
import { nearestCourses, storedCloseness } from "./embeddings";
import { type Grade, first, intervalDays, retrievability, review } from "./fsrs";
import { showQuestion } from "./math";
import { explainFigure, optionsOf } from "./schematic";

const PER_COURSE = 4;
const NEW_SHARE = 0.3; // of a set, when a course in progress has questions waiting
const MORE = 5;
const GRADE: Record<Answer["verdict"], Grade> = { incorrect: 1, partial: 2, correct: 3 };

type Item = {
  id: string; owner: string; course_id: string; module_id: string; concept: string;
  stability: number; difficulty: number; due_at: number; last_reviewed_at: number | null;
  last_verdict: Answer["verdict"] | null; reviews: number; lapses: number;
  catalog_module_id: string | null;
};
type SetRow = {
  id: string; owner: string; course_id: string; item_id: string | null; course_question_id: string | null; bank_id: string | null;
  origin: "bank" | "repeat" | "course" | "generated"; kind: "mcq" | "short"; prompt: string; options: string | null;
  correct_index: number | null; reference: string | null; concept: string; why: string | null;
  figure: string | null; figure_alt: string | null; source_url: string | null;
  status: "ready" | "set" | "answered" | "skipped"; day: string; position: number; created_at: number;
  last_reviewed_at: number | null; session_id: string | null;
};
type SessionRow = { id: string; owner: string; course_id: string; day: string; created_at: number; group_id: string | null; title: string | null };
/** A session over one course, or over several: then `several` is true and there is a part for each course. */
type Session = { id: string; day: string; title: string | null; several: boolean; parts: { id: string; course_id: string }[] };
type Attempt = {
  id: string; question_id: string; response: string; verdict: Answer["verdict"]; score: number; confidence: number | null;
  error_type: string | null; feedback: string; concept: string; due_in_days: number | null;
};
type Draft = Omit<SetRow, "id" | "owner" | "status" | "day" | "position" | "created_at" | "last_reviewed_at" | "session_id"> & {
  /** How often the idea had been answered when it was picked. */
  reviews: number | null;
};
/** What a set is drawn from. `fresh` adds new questions from courses in progress, which only the day's set has. */
type Scope = { courses: string[]; fresh: boolean };
const sessionCourses = (session: Session) => session.parts.map((p) => p.course_id).sort();
const partIds = (session: Session) => JSON.stringify(session.parts.map((p) => p.id));

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** "tomorrow", "in 3 days", "in 3 weeks": the same words on every client. */
function when(days: number) {
  if (days <= 1) return "tomorrow";
  if (days < 14) return `in ${days} days`;
  if (days < 56) return `in ${Math.round(days / 7)} weeks`;
  return `in ${Math.round(days / 30)} months`;
}

/* Items */

/** Make recall items for the learner's passed modules that have none yet, starting each from how the course went. */
async function seedItems(env: Env, owner: string | null, key: string, now: number, courseId: string | null = null) {
  const { results: modules } = await env.DB.prepare(
    `SELECT m.id, m.course_id, m.concepts, m.catalog_module_id FROM modules m JOIN courses c ON c.id = m.course_id
     WHERE c.owner IS ? AND (? IS NULL OR c.id = ?) AND m.status = 'passed' AND NOT EXISTS (SELECT 1 FROM recall_items i WHERE i.module_id = m.id)`,
  ).bind(owner, courseId, courseId).all<{ id: string; course_id: string; concepts: string; catalog_module_id: string | null }>();
  for (const module of modules) {
    const { results: answers } = await env.DB.prepare(
      "SELECT q.concept, a.verdict, a.created_at FROM answers a JOIN questions q ON q.id = a.question_id WHERE q.module_id = ? ORDER BY a.created_at",
    ).bind(module.id).all<{ concept: string; verdict: Answer["verdict"]; created_at: number }>();
    // How often every learner misses each subtopic of a library module. Ideas most people get wrong start out harder.
    const shared = module.catalog_module_id && !module.catalog_module_id.startsWith(privateBankId(""));
    const missRates = new Map<string, number>();
    if (shared) {
      const { results } = await env.DB.prepare(
        `SELECT cq.concept, COUNT(*) AS answered, SUM(a.verdict != 'correct') AS missed
         FROM answers a JOIN questions q ON q.id = a.question_id JOIN catalog_questions cq ON cq.id = q.bank_id
         WHERE cq.catalog_module_id = ? GROUP BY cq.concept HAVING answered >= 5`,
      ).bind(module.catalog_module_id).all<{ concept: string; answered: number; missed: number }>();
      for (const row of results) missRates.set(concept(row.concept), row.missed / row.answered);
    }
    const last = new Map<string, { verdict: Answer["verdict"]; created_at: number }>();
    for (const answer of answers) last.set(concept(answer.concept), answer);
    const concepts = [...new Set([...(JSON.parse(module.concepts) as string[]).map(concept), ...last.keys()])];
    const statements = concepts.map((name, i) => {
      const seen = last.get(name);
      // A subtopic the course never asked about is treated as shaky, so it comes back soon.
      const grade = seen ? GRADE[seen.verdict] : 2;
      const memory = first(grade);
      const rate = missRates.get(name);
      const difficulty = Math.min(10, Math.max(1, memory.difficulty + (rate === undefined ? 0 : (rate - 0.5) * 2)));
      // Spread a module's solid subtopics over a few days, so they don't all come due at once.
      const days = intervalDays(memory.stability) + (grade === 3 ? i % 3 : 0);
      const reviewed = seen?.created_at ?? now;
      return env.DB.prepare(
        `INSERT INTO recall_items (id, owner, course_id, module_id, concept, stability, difficulty, due_at, last_reviewed_at, last_verdict, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (module_id, concept) DO NOTHING`,
      ).bind(crypto.randomUUID(), key, module.course_id, module.id, name, memory.stability, difficulty, reviewed + days * DAY_MS, reviewed, seen?.verdict ?? null, now);
    });
    if (statements.length) await env.DB.batch(statements);
  }
}

/* The day's set */

type History = {
  id: string; kind: "mcq" | "short"; prompt: string; options: string | null; correct_index: number | null; reference: string | null;
  concept: string; figure: string | null; figure_alt: string | null; bank_id: string | null; source_url: string | null;
  verdict: Answer["verdict"]; asked_at: number;
};

/** Items waiting in an open question today, in the day's set or a course session, so no two sets ask the same one at once. */
async function openToday(env: Env, key: string, day: string) {
  const { results } = await env.DB.prepare("SELECT item_id FROM recall_questions WHERE owner = ? AND day = ? AND status = 'set' AND item_id IS NOT NULL")
    .bind(key, day).all<{ item_id: string }>();
  return new Set(results.map((r) => r.item_id));
}

/**
 * Choose up to `size` questions for the learner: recall items first, then new questions from courses in progress.
 * `taken` is what the set already holds. Returns nothing unless one or more recall items can be asked.
 * The day's set draws from the learner's daily source; a session draws only from its courses' passed modules, with
 * no new course questions.
 */
async function pick(env: Env, learner: Learner, owner: string | null, day: string, now: number, size: number, taken: SetRow[], scope: Scope): Promise<Draft[]> {
  const takenItems = new Set([...taken.map((r) => r.item_id), ...(await openToday(env, learner.owner, day))]);
  const inScope = JSON.stringify(scope.courses);
  const takenCourse = new Set(taken.map((r) => r.course_question_id));
  const [{ results: allItems }, { results: waiting }, { results: seenRows }] = await Promise.all([
    env.DB.prepare(
      `SELECT i.*, m.catalog_module_id FROM recall_items i JOIN modules m ON m.id = i.module_id
       WHERE i.owner = ? AND i.course_id IN (SELECT value FROM json_each(?))`,
    ).bind(learner.owner, inScope).all<Item>(),
    !scope.fresh ? Promise.resolve({ results: [] as never[] }) : env.DB.prepare(
      `SELECT q.id, q.course_id, q.kind, q.prompt, q.options, q.concept, q.why, q.figure, q.figure_alt, q.bank_id FROM questions q
       JOIN modules m ON m.id = q.module_id AND m.status = 'active' JOIN courses c ON c.id = q.course_id
       WHERE c.owner IS ? AND c.status = 'active' AND c.id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.question_id = q.id)
       ORDER BY (SELECT COALESCE(MAX(a.created_at), c.created_at) FROM answers a WHERE a.course_id = c.id) DESC, q.round, q.position LIMIT 12`,
    ).bind(owner, inScope).all<{ id: string; course_id: string; kind: "mcq" | "short"; prompt: string; options: string | null; concept: string; why: string | null; figure: string | null; figure_alt: string | null; bank_id: string | null }>(),
    env.DB.prepare(
      `SELECT q.bank_id FROM questions q JOIN courses c ON c.id = q.course_id WHERE c.owner IS ? AND q.bank_id IS NOT NULL
       UNION SELECT bank_id FROM recall_questions WHERE owner = ? AND bank_id IS NOT NULL AND status != 'ready'`,
    ).bind(owner, learner.owner).all<{ bank_id: string }>(),
  ]);
  const items = allItems.filter((i) => !takenItems.has(i.id));
  if (!items.length) return [];

  const pending = waiting.filter((q) => !takenCourse.has(q.id) && (q.kind === "mcq" || learner.short_answers));
  const fresh = pending.slice(0, Math.round(size * NEW_SHARE));
  const room = size - fresh.length;

  const isDue = (item: Item) => localDay(item.due_at, learner.time_zone) <= day;
  const fading = (item: Item) => retrievability((now - (item.last_reviewed_at ?? item.due_at)) / DAY_MS, item.stability);
  const due = items.filter(isDue).sort((a, b) => a.due_at - b.due_at);
  const early = items.filter((i) => !isDue(i)).sort((a, b) => fading(a) - fading(b));
  // Most overdue first with a cap per course, then what isn't due yet, then whatever the cap held back.
  const perCourse = new Map<string, number>();
  const capped: Item[] = [];
  const held: Item[] = [];
  for (const item of [...due, ...early]) {
    const used = perCourse.get(item.course_id) ?? 0;
    if (used < PER_COURSE) {
      capped.push(item);
      perCourse.set(item.course_id, used + 1);
    } else held.push(item);
  }
  const queue = [...capped, ...held];

  const seen = new Set(seenRows.map((r) => r.bank_id));
  const bankCache = new Map<string, Promise<BankQuestion[]>>();
  const bankOf = (moduleId: string) => {
    if (!bankCache.has(moduleId)) {
      bankCache.set(moduleId, env.DB.prepare("SELECT * FROM catalog_questions WHERE catalog_module_id = ? ORDER BY position").bind(moduleId).all<BankQuestion>().then((r) => r.results));
    }
    return bankCache.get(moduleId)!;
  };
  /** Everything this learner has already been asked on the item, in the course and in recall, oldest first. */
  const historyOf = async (item: Item) => {
    const [course, recall] = await Promise.all([
      env.DB.prepare(
        `SELECT q.id, q.kind, q.prompt, q.options, q.correct_index, q.reference, q.concept, q.figure, q.figure_alt, q.bank_id, q.source_url, a.verdict, a.created_at AS asked_at
         FROM questions q JOIN answers a ON a.question_id = q.id WHERE q.module_id = ?`,
      ).bind(item.module_id).all<History>(),
      env.DB.prepare(
        `SELECT r.id, r.kind, r.prompt, r.options, r.correct_index, r.reference, r.concept, r.figure, r.figure_alt, r.bank_id, r.source_url, t.verdict, t.created_at AS asked_at
         FROM recall_questions r JOIN recall_attempts t ON t.question_id = r.id WHERE r.item_id = ?`,
      ).bind(item.id).all<History>(),
    ]);
    return [...course.results.filter((q) => concept(q.concept) === item.concept), ...recall.results].sort((a, b) => a.asked_at - b.asked_at);
  };

  let shortsLeft = learner.short_answers ? Math.round(size / 5) : 0;
  const used = new Set<string>();
  const drafts: Draft[] = [];
  const keyed = (kind: "mcq" | "short", options: string | null, correctIndex: number | null) => {
    if (kind !== "mcq" || !options || correctIndex === null) return { options: null, correct_index: null };
    // Placed again, so a question that comes back doesn't keep its answer in the same spot.
    const placed = placeOptions(JSON.parse(options) as string[], correctIndex);
    return { options: JSON.stringify(placed.options), correct_index: placed.correctIndex };
  };

  for (const item of queue) {
    if (drafts.length >= room) break;
    // Every fourth question is a short answer when the learner allows them, since writing an answer tests recall harder.
    const wantShort = shortsLeft > 0 && drafts.length % 4 === 3;
    const kinds: ("mcq" | "short")[] = wantShort ? ["short", "mcq"] : shortsLeft > 0 ? ["mcq", "short"] : ["mcq"];
    const missed = item.last_verdict !== null && item.last_verdict !== "correct";
    const history = await historyOf(item);
    const unseen = item.catalog_module_id
      ? (await bankOf(item.catalog_module_id)).filter((q) => concept(q.concept) === item.concept && !seen.has(q.id) && !used.has(q.id))
      : [];
    const missedIds = history.filter((q) => q.verdict !== "correct" && q.bank_id).map((q) => q.bank_id!);
    const closeness = unseen.length > 1 && missedIds.length ? await storedCloseness(env, unseen.map((q) => q.id), missedIds) : new Map<string, number>();
    const near = (q: BankQuestion) => Math.round((closeness.get(q.id) ?? 0) * 20);

    let draft: Draft | null = null;
    for (const kind of kinds) {
      // Reviewed before generated, then closest to what they missed, then easiest.
      const bank = unseen.filter((q) => q.kind === kind && (kind === "short" || (q.options && q.correct_index !== null)))
        .sort((a, b) => Number(a.source === "generated") - Number(b.source === "generated") || near(b) - near(a) || a.difficulty - b.difficulty || a.position - b.position)[0];
      if (!bank) continue;
      used.add(bank.id);
      draft = {
        course_id: item.course_id, item_id: item.id, reviews: item.reviews, course_question_id: null, bank_id: bank.id, origin: "bank", kind,
        prompt: bank.prompt, ...keyed(kind, bank.options, bank.correct_index), reference: bank.reference, concept: item.concept,
        why: missed ? "You missed this last time, so here it is from another angle." : null,
        figure: bank.figure, figure_alt: bank.figure_alt, source_url: bank.source_url,
      };
      break;
    }
    if (!draft) {
      for (const kind of kinds.includes("short") ? (["mcq", "short"] as const) : (["mcq"] as const)) {
        const again = history.find((q) => q.kind === kind && q.reference && (kind === "short" || (q.options && q.correct_index !== null)));
        if (!again) continue;
        draft = {
          course_id: item.course_id, item_id: item.id, reviews: item.reviews, course_question_id: null, bank_id: again.bank_id, origin: "repeat", kind,
          prompt: again.prompt, ...keyed(kind, again.options, again.correct_index), reference: again.reference, concept: item.concept,
          why: missed ? "You missed this last time, so here it is again." : null,
          figure: again.figure, figure_alt: again.figure_alt, source_url: again.source_url,
        };
        break;
      }
    }
    if (!draft) continue; // nothing to ask on this subtopic
    if (draft.kind === "short") shortsLeft--;
    drafts.push(draft);
  }
  if (!drafts.length) return [];

  for (const q of fresh) {
    drafts.push({
      course_id: q.course_id, item_id: null, reviews: null, course_question_id: q.id, bank_id: null, origin: "course", kind: q.kind,
      prompt: q.prompt, options: q.options, correct_index: null, reference: null, concept: concept(q.concept), why: q.why,
      figure: q.figure, figure_alt: q.figure_alt, source_url: null,
    });
  }
  return shuffled(drafts);
}

const SET_ROW = "SELECT r.*, i.last_reviewed_at FROM recall_questions r LEFT JOIN recall_items i ON i.id = r.item_id";
// 'ready' marks a question set aside when its course left the source. It isn't in the set, but can come back to it.
const loadSet = async (env: Env, key: string, day: string) =>
  (await env.DB.prepare(`${SET_ROW} WHERE r.owner = ? AND r.day = ? AND r.session_id IS NULL AND r.status != 'ready' ORDER BY r.position`).bind(key, day).all<SetRow>()).results;
const loadSession = async (env: Env, session: Session) =>
  (await env.DB.prepare(`${SET_ROW} WHERE r.session_id IN (SELECT value FROM json_each(?)) AND r.status != 'ready' ORDER BY r.position`).bind(partIds(session)).all<SetRow>()).results;

/** The next free position in the day's set, counting the questions set aside. */
const nextPosition = async (env: Env, key: string, day: string) =>
  (await env.DB.prepare("SELECT COALESCE(MAX(position) + 1, 0) AS n FROM recall_questions WHERE owner = ? AND day = ? AND session_id IS NULL").bind(key, day).first<{ n: number }>())!.n;

/**
 * Add questions to the day's set, or to a course session. If another request added the same positions first,
 * this one's batch fails and theirs stands. An idea answered since it was picked is left out.
 * Nothing is added to a finished day's set unless the learner asked for `more`.
 */
const insertDrafts = (env: Env, key: string, day: string, start: number, drafts: Draft[], now: number, session: Session | null, more = false) =>
  drafts.map((d, i) => env.DB.prepare(
    `INSERT INTO recall_questions (id, owner, course_id, item_id, course_question_id, bank_id, origin, kind, prompt, options, correct_index, reference, concept, why, figure, figure_alt, source_url, status, day, position, created_at, session_id)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'set', ?, ?, ?, ? WHERE (? IS NULL OR EXISTS (SELECT 1 FROM recall_items WHERE id = ? AND reviews = ?))
       AND (? OR NOT EXISTS (SELECT 1 FROM learner_days WHERE owner = ? AND day = ? AND recall_done = 1))`,
  ).bind(crypto.randomUUID(), key, d.course_id, d.item_id, d.course_question_id, d.bank_id, d.origin, d.kind, d.prompt, d.options, d.correct_index, d.reference, d.concept, d.why, d.figure, d.figure_alt, d.source_url, day, start + i, now, session?.parts.find((p) => p.course_id === d.course_id)?.id ?? null, d.item_id, d.item_id, d.reviews, session || more ? 1 : 0, key, day));

async function addToSet(env: Env, key: string, day: string, start: number, drafts: Draft[], now: number, session: Session | null = null, more = false) {
  if (!drafts.length) return;
  try {
    await env.DB.batch(insertDrafts(env, key, day, start, drafts, now, session, more));
  } catch (error) {
    console.log(JSON.stringify({ message: "another request was adding to recall at the same time", error: String(error) }));
  }
}

/**
 * Today's set, built on first use, and the source it follows. The source is read after the questions, so a change made
 * in between shows as an open question from outside it, and is applied here before anything is shown.
 * A course question answered on the course screen closes its entry here.
 */
async function daySet(env: Env, learner: Learner, owner: string | null, day: string, now: number) {
  let rows = await loadSet(env, learner.owner, day);
  let source = await dailySource(env, owner);
  if (rows.some((r) => r.status === "set" && !source.course_ids.includes(r.course_id))) {
    source = await resetDay(env, learner, owner, now);
    rows = await loadSet(env, learner.owner, day);
  }
  if (!rows.length && !(await isDone(env, learner.owner, day))) {
    await seedItems(env, owner, learner.owner, now);
    const drafts = await pick(env, learner, owner, day, now, learner.daily_goal, [], { courses: source.course_ids, fresh: true });
    await addToSet(env, learner.owner, day, await nextPosition(env, learner.owner, day), drafts, now);
    source = await followSource(env, learner, owner, now, source);
    rows = await loadSet(env, learner.owner, day);
  }
  rows = await closeAnswered(env, learner, day, rows);
  return { rows, source, done: await isDone(env, learner.owner, day) };
}

const isDone = async (env: Env, key: string, day: string) =>
  Boolean(await env.DB.prepare("SELECT 1 FROM learner_days WHERE owner = ? AND day = ? AND recall_done = 1").bind(key, day).first());

/**
 * Mark the day's recall as finished if this question is the last one open in its set. Run it in the same transaction,
 * just before the question is closed. Only closing a question finishes a set, and the mark is never taken off: "5 more"
 * adds to a finished day. `and` is a further condition, with its values.
 */
const finishing = (env: Env, id: string, and = "", ...values: string[]) =>
  env.DB.prepare(
    `INSERT INTO learner_days (owner, day, recall_done) SELECT r.owner, r.day, 1 FROM recall_questions r
     WHERE r.id = ? AND r.session_id IS NULL AND r.status = 'set' ${and}
       AND NOT EXISTS (SELECT 1 FROM recall_questions o WHERE o.owner = r.owner AND o.day = r.day AND o.session_id IS NULL AND o.status = 'set' AND o.id != r.id)
     ON CONFLICT (owner, day) DO UPDATE SET recall_done = 1`,
  ).bind(id, ...values);

/** Close the set's course questions that were answered on the course screen. */
async function closeAnswered(env: Env, learner: Learner, day: string, rows: SetRow[]) {
  const open = rows.filter((r) => r.origin === "course" && r.status === "set");
  if (open.length) {
    const { results } = await env.DB.prepare(`SELECT question_id FROM answers WHERE question_id IN (${open.map(() => "?").join(", ")})`)
      .bind(...open.map((r) => r.course_question_id)).all<{ question_id: string }>();
    const answered = new Set(results.map((r) => r.question_id));
    const closed = open.filter((r) => answered.has(r.course_question_id!));
    if (closed.length) {
      await env.DB.batch(closed.flatMap((r) => [finishing(env, r.id), env.DB.prepare("UPDATE recall_questions SET status = 'answered' WHERE id = ?").bind(r.id)]));
      for (const row of closed) row.status = "answered";
      await countDay(env, learner, day);
    }
  }
  return rows;
}

/**
 * Bring today's set in line with the daily source. Unanswered questions from courses outside it are set aside, not
 * deleted, so an answer being graded is still stored and changing back brings them back. A learner part-way through
 * gets the set filled up from the new source. Nothing is added back to a finished day, which every write here checks
 * for itself, since the learner can finish it in another tab meanwhile. Returns the source it follows now.
 */
async function resetDay(env: Env, learner: Learner, owner: string | null, now: number): Promise<Source> {
  const day = await currentDay(env, learner, now);
  const key = learner.owner;
  const source = await dailySource(env, owner);
  const scope = JSON.stringify(source.course_ids);
  const before = await closeAnswered(env, learner, day, await loadSet(env, key, day));
  const today = "owner = ? AND day = ? AND session_id IS NULL";
  const { results: aside } = await env.DB.prepare(`SELECT id FROM recall_questions WHERE ${today} AND status = 'ready'`).bind(key, day).all<{ id: string }>();
  if (!aside.length && !before.some((r) => r.status === "set")) return source;

  const { meta } = await env.DB.prepare(`UPDATE recall_questions SET status = 'ready' WHERE ${today} AND status = 'set' AND course_id NOT IN (SELECT value FROM json_each(?))`)
    .bind(key, day, scope).run();
  if ((!meta.changes && !aside.length) || (await isDone(env, key, day))) return source;
  const goal = Math.max(learner.daily_goal, before.length);
  // What was set aside comes back first, unless its idea has been asked again since.
  const { results: back } = await env.DB.prepare(
    `SELECT id FROM recall_questions r WHERE ${today} AND status = 'ready' AND course_id IN (SELECT value FROM json_each(?))
     AND NOT EXISTS (SELECT 1 FROM recall_questions o WHERE o.owner = r.owner AND o.day = r.day AND o.id != r.id AND o.item_id = r.item_id AND o.status IN ('set', 'answered'))
     AND NOT EXISTS (SELECT 1 FROM recall_questions o WHERE o.owner = r.owner AND o.day = r.day AND o.id != r.id AND o.course_question_id = r.course_question_id AND o.status IN ('set', 'answered'))
     ORDER BY position LIMIT ?`,
  ).bind(key, day, scope, Math.max(0, goal - (await loadSet(env, key, day)).length)).all<{ id: string }>();
  for (const { id } of back) {
    // One at a time, since the same idea can have been set aside twice. OR IGNORE leaves the second where it is.
    await env.DB.prepare("UPDATE OR IGNORE recall_questions SET status = 'set' WHERE id = ? AND status = 'ready' AND NOT EXISTS (SELECT 1 FROM learner_days WHERE owner = ? AND day = ? AND recall_done = 1)").bind(id, key, day).run();
  }
  const rows = await loadSet(env, key, day);
  if (rows.length < goal) {
    await seedItems(env, owner, key, now);
    const drafts = await pick(env, learner, owner, day, now, goal - rows.length, rows, { courses: source.course_ids, fresh: true });
    await addToSet(env, key, day, await nextPosition(env, key, day), drafts, now);
  }
  return followSource(env, learner, owner, now, source);
}

const sameCourses = (a: Source, b: Source) => String([...a.course_ids].sort()) === String([...b.course_ids].sort());

/**
 * Bring the day's set in line if the source has changed since it was `used`. Call it after changing the source, and
 * after adding to the set: a change made while the questions were being chosen may have been applied before they were
 * stored. Returns the source as it is now.
 */
async function followSource(env: Env, learner: Learner, owner: string | null, now: number, used: Source): Promise<Source> {
  const source = await dailySource(env, owner);
  return sameCourses(source, used) ? source : resetDay(env, learner, owner, now);
}

/* What the clients see */

const OFF = "Every course is turned off for daily recall. Choose the courses it draws from in Settings.";

type CourseCard = Awaited<ReturnType<typeof listCourses>>[number];

/**
 * The recall part of Today, or of a course session when `session` is given. The same shape either way, so every
 * client draws both with the same screens. Never includes an answer key.
 */
async function recallView(env: Env, learner: Learner, rows: SetRow[], courses: CourseCard[], skipped: boolean, now: number, source: Source, session: Session | null = null, inSession = false, aside = false, finishedOn: string | null = null) {
  const day = session?.day ?? rows[0]?.day ?? finishedOn;
  const courseIds = rows.filter((r) => r.course_question_id).map((r) => r.course_question_id!);
  const [attempts, courseAnswers, unused] = await Promise.all([
    day
      ? env.DB.prepare("SELECT t.question_id, t.verdict, t.concept, t.due_in_days FROM recall_attempts t JOIN recall_questions r ON r.id = t.question_id WHERE r.owner = ? AND r.day = ? AND (CASE WHEN ? IS NULL THEN r.session_id IS NULL ELSE r.session_id IN (SELECT value FROM json_each(?)) END)")
        .bind(learner.owner, day, session && partIds(session), session && partIds(session)).all<{ question_id: string; verdict: Answer["verdict"]; concept: string; due_in_days: number | null }>().then((r) => r.results)
      : [],
    courseIds.length
      ? env.DB.prepare(`SELECT question_id, verdict FROM answers WHERE question_id IN (${courseIds.map(() => "?").join(", ")})`)
        .bind(...courseIds).all<{ question_id: string; verdict: Answer["verdict"] }>().then((r) => r.results)
      : [],
    // Items another "5 more" could still ask: in this set's courses, not in this set, and not open in another set today.
    session
      ? env.DB.prepare(
        `SELECT COUNT(*) AS n FROM recall_items i WHERE i.owner = ? AND i.course_id IN (SELECT value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM recall_questions r WHERE r.item_id = i.id AND ((r.session_id IN (SELECT value FROM json_each(?)) AND r.status != 'ready') OR (r.day = ? AND r.status = 'set')))`,
      ).bind(learner.owner, JSON.stringify(source.course_ids), partIds(session), session.day).first<{ n: number }>()
      : day
        ? env.DB.prepare(
          `SELECT COUNT(*) AS n FROM recall_items i WHERE i.owner = ? AND i.course_id IN (SELECT value FROM json_each(?))
           AND NOT EXISTS (SELECT 1 FROM recall_questions r WHERE r.item_id = i.id AND r.day = ? AND r.status != 'ready' AND (r.session_id IS NULL OR r.status = 'set'))`,
        ).bind(learner.owner, JSON.stringify(source.course_ids), day).first<{ n: number }>()
        : null,
  ]);
  const verdicts = new Map<string, Answer["verdict"]>([
    ...attempts.map((a) => [a.question_id, a.verdict] as const),
    ...rows.flatMap((r) => {
      const answer = courseAnswers.find((a) => a.question_id === r.course_question_id);
      return answer ? [[r.id, answer.verdict] as const] : [];
    }),
  ]);
  const next = rows.find((r) => r.status === "set") ?? null;
  const byCourse = new Map(courses.map((c) => [c.id, c]));
  // Every course is turned off for daily recall, so the day's set has nothing to draw from.
  const off = !session && courses.length > 0 && !source.course_ids.length;
  const answered = rows.filter((r) => r.status === "answered").length;
  const correct = [...verdicts.values()].filter((v) => v === "correct").length;
  const left = rows.filter((r) => r.status === "set").length;
  const status = !rows.length ? (finishedOn ? "done" : "empty") : !next ? "done" : skipped && !session ? "skipped" : "ready";
  const seenConcepts = new Set<string>();
  const nothingPassed = source.id && !inSession && !courses.some((c) => c.passed && source.course_ids.includes(c.id))
    ? `Nothing in ${source.label} has been passed yet. Pass a module in one of its courses and its ideas come back here.` : null;
  // The words under the heading are written here, so the web app and both phone apps say the same thing.
  const lead = {
    empty: session
      ? "Nothing is left in this recall. Its questions moved to one you started later, or their course was deleted."
      : off
      ? OFF
      : nothingPassed ?? (inSession
        ? "Your ideas due today are in the recall you started. Finish it, and anything left comes back here."
        : "When you pass a module, its ideas come back here a few days later as new questions."),
    skipped: "Recall is skipped for today.",
    // Part-way through when the source changed to one with nothing more to ask, so the day isn't finished.
    done: off && !finishedOn ? OFF : aside && !unused?.n ? (nothingPassed ?? `Nothing more to ask from ${source.label} today. The rest of today's questions are in your other courses.`) : answered ? `Recall done, ${correct} of ${answered} right.` : "Recall done for today.",
    ready: left < rows.length
      ? `${left} of ${rows.length} left.`
      : `${plural(rows.length, "question")} from ${session || source.id ? source.label : "your courses"}. About ${plural(Math.max(1, Math.round(rows.length * 0.4)), "minute")}.`,
  }[status];
  const seen = (days: number | null) => (days === null ? "" : days === 0 ? " · last seen today" : days === 1 ? " · last seen yesterday" : ` · last seen ${days} days ago`);
  const lastSeen = next?.last_reviewed_at == null ? null : Math.max(0, Math.floor((now - next.last_reviewed_at) / DAY_MS));
  const text = next && showQuestion({ ...next, options: optionsOf(next.options), feedback: null });
  return {
    status,
    lead,
    /** "day" for the day's set, "course" for a "Recall this course" session, "curriculum" for one over picked courses. */
    scope: !session ? "day" : session.several ? "curriculum" : "course",
    /** What it draws from. `id` is the curriculum daily recall uses, or null. */
    source: { id: source.id, label: source.label },
    /** The session to send with "5 more", or null for the day's set. */
    session: session?.id ?? null,
    course_id: session && !session.several ? session.parts[0]!.course_id : null,
    off,
    total: rows.length,
    answered,
    correct,
    /** One entry per question, in order: its verdict, "skipped", or "open". */
    marks: rows.map((r) => (r.status === "skipped" ? "skipped" : r.status === "answered" ? (verdicts.get(r.id) ?? "correct") : "open")),
    more_available: Boolean(unused?.n),
    question: next
      ? {
          id: next.id, kind: next.kind, prompt: text!.prompt, options: text!.options,
          concept: next.concept, why: text!.why, figure: next.figure, figure_alt: next.figure_alt,
          // Counted in the set rather than from the stored position, which has gaps once a course is turned off.
          new: next.origin === "course", number: rows.indexOf(next) + 1, last_seen_days: lastSeen,
          // "taints and tolerations · last seen 9 days ago", under the course's name. Subtopic names are stored in
          // lower case and shown that way everywhere, since capitalising them would turn "sdk" into "Sdk".
          detail: next.origin === "course" ? `${next.concept} · new in your course` : `${next.concept}${seen(lastSeen)}`,
          course: byCourse.get(next.course_id) ?? null,
        }
      : null,
    // The soonest three, so the finished screen can say what comes back when.
    coming_back: attempts.filter((a) => a.due_in_days !== null).sort((a, b) => a.due_in_days! - b.due_in_days!)
      .filter((a) => !seenConcepts.has(a.concept) && seenConcepts.add(a.concept)).slice(0, 3)
      .map((a) => ({ concept: a.concept, when: when(a.due_in_days!) })),
  };
}

/** The course to carry on with: the one answered in most recently that isn't finished. */
async function continueCard(env: Env, owner: string | null, courses: CourseCard[]) {
  const open = courses.filter((c) => c.status !== "complete");
  if (!open.length) return null;
  const { results } = await env.DB.prepare(
    "SELECT c.id, (SELECT MAX(a.created_at) FROM answers a WHERE a.course_id = c.id) AS last FROM courses c WHERE c.owner IS ? AND c.status != 'complete'",
  ).bind(owner).all<{ id: string; last: number | null }>();
  const last = new Map(results.map((r) => [r.id, r.last]));
  const course = [...open].sort((a, b) => (last.get(b.id) ?? b.created_at) - (last.get(a.id) ?? a.created_at))[0]!;
  const module = await env.DB.prepare(
    `SELECT m.position, m.title,
       (SELECT COUNT(*) FROM questions q WHERE q.module_id = m.id AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.question_id = q.id)) AS waiting
     FROM modules m WHERE m.course_id = ? AND m.status = 'active'`,
  ).bind(course.id).first<{ position: number; title: string; waiting: number }>();
  const total = course.modules;
  const place = module ? `Module ${module.position + 1} of ${total}` : "";
  return {
    course,
    waiting: module?.waiting ?? 0,
    last_module: Boolean(module && module.position === total - 1),
    detail: !module ? "Being planned" : module.waiting ? `${place} · ${plural(module.waiting, "question")} waiting` : `${place} · the next questions are on their way`,
  };
}

/**
 * The library course to take next, when the learner is on a course's last module or has nothing in progress:
 * one the course they are finishing leads to, else the closest in meaning, else the next in its topic.
 */
async function upNext(env: Env, courses: CourseCard[], current: Awaited<ReturnType<typeof continueCard>>) {
  if (current && !current.last_module) return null;
  const source = current?.course ?? courses.find((c) => c.status === "complete");
  if (!source) return null;
  const started = new Set(courses.map((c) => c.catalog_id).filter(Boolean));
  const title = source.title ?? source.prompt;
  const card = async (ids: string[], reason: string, detail: string) => {
    const id = ids.find((x) => !started.has(x));
    const found = id ? (await catalogCards(env, [id]))[0] : undefined;
    return found ? { course: found, reason, detail } : null;
  };
  try {
    if (source.catalog_id) {
      const { results } = await env.DB.prepare(
        "SELECT p.course_id AS id FROM course_prerequisites p JOIN catalog_courses c ON c.id = p.course_id WHERE p.requires_id = ? AND c.visibility = 'public' ORDER BY c.position",
      ).bind(source.catalog_id).all<{ id: string }>();
      const leads = await card(results.map((r) => r.id), "leads_to", `Builds on ${title}`);
      if (leads) return leads;
    }
    const bank = source.catalog_id ?? privateBankId(source.id);
    const similar = await card((await nearestCourses(env, bank, 6)).map((n) => n.id), "similar", `Close to ${title}`);
    if (similar) return similar;
    const { results } = await env.DB.prepare(
      `SELECT c.id FROM course_embeddings e JOIN catalog_courses c ON c.id = e.course_id
       WHERE c.visibility = 'public' AND e.topic_id = (SELECT topic_id FROM course_embeddings WHERE course_id = ?) AND c.id != ?
       ORDER BY CASE c.level WHEN 'intro' THEN 0 WHEN 'intermediate' THEN 1 ELSE 2 END, c.position`,
    ).bind(bank, bank).all<{ id: string }>();
    return await card(results.map((r) => r.id), "topic", "Next in the same topic");
  } catch (error) {
    // Up next is a suggestion. Today still loads without it.
    console.error(JSON.stringify({ message: "up next failed", error: String(error) }));
    return null;
  }
}

/** Three intro courses from different tracks, for a learner with no courses yet. */
async function starterPicks(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT id, track FROM catalog_courses WHERE visibility = 'public' ORDER BY CASE level WHEN 'intro' THEN 0 WHEN 'intermediate' THEN 1 ELSE 2 END, position, track LIMIT 40",
  ).all<{ id: string; track: string }>();
  const tracks = new Set<string>();
  const ids = results.filter((r) => !tracks.has(r.track) && tracks.add(r.track)).slice(0, 3).map((r) => r.id);
  return ids.length ? catalogCards(env, ids) : [];
}

/** The streak and the recall part of Today, or of a course session: what every recall action returns. */
async function state(env: Env, learner: Learner, owner: string | null, now: number, courses?: CourseCard[], session: Session | null = null) {
  const cards = courses ?? (await listCourses(env, owner));
  if (session) {
    const streak = await streakView(env, learner, now);
    const course = cards.find((c) => c.id === session.parts[0]?.course_id);
    const source = { id: null, label: session.title ?? course?.title ?? course?.prompt ?? "this course", course_ids: sessionCourses(session) };
    return { streak, recall: await recallView(env, learner, await loadSession(env, session), cards, false, now, source, session) };
  }
  const day = await currentDay(env, learner, now);
  const { rows, source, done } = await daySet(env, learner, owner, day, now);
  const streak = await streakView(env, learner, now);
  // An empty day can mean the ideas due are all open in a course session started first, so Today says so.
  const inSession = !rows.length && !done && (await openToday(env, learner.owner, day)).size > 0;
  const aside = !done && rows.length > 0 && !rows.some((r) => r.status === "set")
    && Boolean(await env.DB.prepare("SELECT 1 FROM recall_questions WHERE owner = ? AND day = ? AND session_id IS NULL AND status = 'ready' AND course_id NOT IN (SELECT value FROM json_each(?))")
      .bind(learner.owner, day, JSON.stringify(source.course_ids)).first());
  return { streak, recall: await recallView(env, learner, rows, cards, streak.recall_skipped, now, source, null, inSession, aside, done ? day : null) };
}

/** Everything the Today screen needs, in one call. */
export async function today(env: Env, owner: string | null, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  const courses = await listCourses(env, owner);
  const { streak, recall } = await state(env, learner, owner, now, courses);
  // With nothing to recall in the chosen curriculum yet, the course to carry on with is one of its own.
  const own = recall.status === "empty" && recall.source.id ? (await dailySource(env, owner)).course_ids : null;
  const current = (own && (await continueCard(env, owner, courses.filter((c) => own.includes(c.id))))) ?? (await continueCard(env, owner, courses));
  return {
    day: streak.day,
    streak,
    recall,
    continue: current,
    up_next: await upNext(env, courses, current),
    /** A recall session started today and not finished, to carry on with. */
    unfinished: (await openSessions(env, learner.owner, streak.day, courses))[0]?.card ?? null,
    picks: courses.length ? [] : await starterPicks(env),
  };
}

/* Actions */

const ASKED_AGAIN = "You've already answered this idea in another recall, so this answer wasn't counted. Skip to the next question.";
const SKIPPED = "You skipped that question, so it wasn't graded. It will come back another day.";

async function findRow(env: Env, key: string, id: string) {
  const row = await env.DB.prepare("SELECT r.*, i.last_reviewed_at FROM recall_questions r LEFT JOIN recall_items i ON i.id = r.item_id WHERE r.id = ? AND r.owner = ?")
    .bind(id, key).first<SetRow>();
  if (!row) throw new AnswerError("That question doesn't exist.", 404);
  return row;
}

/** What a client that takes answers as letters needs before it submits one: the options as stored and as the learner reads them, and whether it is closed. */
export async function recallChoices(env: Env, owner: string | null, id: string) {
  const row = await findRow(env, ownerKey(owner), id);
  // A course question can be answered on the course screen first, which closes it here only on the next read.
  const inCourse = row.course_question_id && (await env.DB.prepare("SELECT 1 FROM answers WHERE question_id = ?").bind(row.course_question_id).first());
  const options = optionsOf(row.options);
  return { options, shown: showQuestion({ ...row, options, feedback: null }).options, answered: row.status === "answered" || Boolean(inCourse) };
}

const asSession = (rows: SessionRow[]): Session => ({
  id: rows[0]!.group_id ?? rows[0]!.id, day: rows[0]!.day, title: rows[0]!.title, several: rows[0]!.group_id !== null,
  parts: rows.map(({ id, course_id }) => ({ id, course_id })),
});

/** A session by its id, or by the id of one of its parts, which is what its questions hold. */
async function findSession(env: Env, key: string, id: string | null): Promise<Session | null> {
  if (!id) return null;
  const { results } = await env.DB.prepare(
    `SELECT * FROM recall_sessions WHERE owner = ? AND (id = ? OR group_id = ? OR group_id = (SELECT group_id FROM recall_sessions WHERE id = ?))`,
  ).bind(key, id, id, id).all<SessionRow>();
  return results.length ? asSession(results) : null;
}

/** Today's sessions that still have a question open, newest first, with how to show each one. */
async function openSessions(env: Env, key: string, day: string, courses: CourseCard[] = []) {
  const { results } = await env.DB.prepare(
    `SELECT s.*, (SELECT COUNT(*) FROM recall_questions r WHERE r.session_id = s.id AND r.status = 'set') AS open
     FROM recall_sessions s WHERE s.owner = ? AND s.day = ? ORDER BY s.created_at DESC`,
  ).bind(key, day).all<SessionRow & { open: number }>();
  const groups = new Map<string, (SessionRow & { open: number })[]>();
  for (const row of results) groups.set(row.group_id ?? row.id, [...(groups.get(row.group_id ?? row.id) ?? []), row]);
  return [...groups.values()].map((rows) => {
    const session = asSession(rows);
    const left = rows.reduce((sum, r) => sum + r.open, 0);
    const course = courses.find((c) => c.id === session.parts[0]!.course_id);
    return { session, left, card: { session: session.id, label: session.title ?? course?.title ?? course?.prompt ?? "Recall", left: `${plural(left, "question")} left` } };
  }).filter((s) => s.left > 0);
}

const revealAttempt = (row: SetRow, attempt: Attempt) => {
  const options = optionsOf(row.options);
  const text = showQuestion({ ...row, options, feedback: attempt.feedback });
  const chosen = options ? options.indexOf(attempt.response) : -1;
  return {
    question_id: row.id, chosen_index: chosen < 0 ? null : chosen, response: text.options?.[chosen] ?? attempt.response, verdict: attempt.verdict, score: attempt.score, confidence: attempt.confidence,
    error_type: attempt.error_type, feedback: text.feedback, correct_index: row.correct_index, reference: text.reference, source_url: row.source_url,
    ...explainFigure({ prompt: row.prompt, options, correct_index: row.correct_index, reference: row.reference }),
  };
};

/**
 * Grade one recall question, move its subtopic's schedule, and count the answer toward the day.
 * Returns the verdict, when the subtopic comes back, and the state of the set with the next question.
 */
export async function answerRecall(env: Env, owner: string | null, id: string, rawResponse: string, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  const row = await findRow(env, learner.owner, id);
  const session = await findSession(env, learner.owner, row.session_id);
  // A skip is final for the day: the subtopic stays due, so a late or repeated answer must not move its schedule.
  if (row.status === "skipped") throw new AnswerError(SKIPPED, 409);

  if (row.origin === "course") {
    // A question from a course in progress: the course grades it, exactly as on its own screen.
    const result = await answerQuestion(env, row.course_question_id!, rawResponse, owner, zone);
    await env.DB.batch([finishing(env, row.id), env.DB.prepare("UPDATE recall_questions SET status = 'answered' WHERE id = ? AND status IN ('set', 'ready')").bind(row.id)]);
    await countDay(env, learner, await currentDay(env, learner, now));
    return { result: { ...result, question_id: row.id }, schedule: null, ...(await state(env, learner, owner, now)) };
  }

  const findAttempt = () => env.DB.prepare("SELECT * FROM recall_attempts WHERE question_id = ?").bind(row.id).first<Attempt>();
  let attempt = await findAttempt();
  if (!attempt) {
    const options: string[] | null = row.options ? JSON.parse(row.options) : null;
    const response = rawResponse.trim();
    let chosen: string;
    let graded: { verdict: Answer["verdict"]; confidence: number | null; errorType: string | null; feedback: string };
    if (options) {
      const index = Number(response);
      if (!response || !Number.isInteger(index) || index < 0 || index >= options.length) throw new AnswerError("Pick one of the options.", 400);
      chosen = options[index]!;
      graded = { verdict: index === row.correct_index ? "correct" : "incorrect", confidence: null, errorType: null, feedback: row.reference ?? "" };
    } else {
      if (!response) throw new AnswerError("Write an answer first.", 400);
      if (response.length > 4000) throw new AnswerError("Keep your answer under 4000 characters.", 400);
      chosen = response;
      const course = await env.DB.prepare("SELECT prompt FROM courses WHERE id = ?").bind(row.course_id).first<{ prompt: string }>();
      graded = await gradeShort(env, course?.prompt ?? "", { concept: row.concept, prompt: row.prompt, reference: row.reference ?? "" }, chosen);
    }

    const item = await env.DB.prepare("SELECT * FROM recall_items WHERE id = ?").bind(row.item_id).first<Item>();
    if (!item) throw new AnswerError("That question doesn't exist.", 404);
    const elapsed = item.last_reviewed_at === null ? 0 : Math.max(0, (now - item.last_reviewed_at) / DAY_MS);
    const memory = review(item, GRADE[graded.verdict], elapsed);
    const days = intervalDays(memory.stability);
    const day = await currentDay(env, learner, now);
    const attemptId = crypto.randomUUID();
    // One transaction. The attempt is stored only while the question is still open, so if another request answered
    // or skipped it first, this attempt isn't stored, and then nothing else here applies. A question set aside by a
    // change of source, or taken over by another session, still takes its answer, unless its idea has been answered
    // since. An attempt is dated no earlier than any question on its idea, so "since" holds however long grading took.
    // Any other open question on the idea is set aside, so one idea is never graded twice from two screens.
    const mine = "EXISTS (SELECT 1 FROM recall_attempts WHERE id = ?)";
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO recall_attempts (id, owner, question_id, item_id, course_id, concept, day, response, verdict, score, confidence, error_type, feedback, days_since_last, stability_before, stability_after, due_in_days, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, MAX(?, (SELECT MAX(created_at) FROM recall_questions WHERE item_id = ?)) WHERE EXISTS (SELECT 1 FROM recall_questions r WHERE r.id = ? AND (r.status = 'set' OR (r.status = 'ready'
           AND NOT EXISTS (SELECT 1 FROM recall_attempts t WHERE t.item_id = r.item_id AND t.created_at >= r.created_at))))
         ON CONFLICT (question_id) DO NOTHING`,
      ).bind(attemptId, learner.owner, row.id, item.id, row.course_id, row.concept, day, chosen, graded.verdict, SCORE[graded.verdict], graded.confidence, graded.errorType, graded.feedback, elapsed, item.stability, memory.stability, days, now, item.id, row.id),
      finishing(env, row.id, `AND ${mine}`, attemptId),
      env.DB.prepare(`UPDATE recall_questions SET status = 'answered' WHERE id = ? AND ${mine}`).bind(row.id, attemptId),
      env.DB.prepare(`UPDATE recall_questions SET status = 'ready' WHERE owner = ? AND item_id = ? AND id != ? AND status = 'set' AND ${mine}`)
        .bind(learner.owner, item.id, row.id, attemptId),
      env.DB.prepare(
        `UPDATE recall_items SET stability = ?, difficulty = ?, due_at = ?, last_reviewed_at = ?, last_verdict = ?, reviews = reviews + 1, lapses = lapses + ? WHERE id = ? AND ${mine}`,
      ).bind(memory.stability, memory.difficulty, now + days * DAY_MS, now, graded.verdict, graded.verdict === "incorrect" ? 1 : 0, item.id, attemptId),
    ]);
    attempt = await findAttempt();
    // No attempt at all means a skip, or an answer to the same idea elsewhere, got there first.
    if (!attempt) throw new AnswerError((await findRow(env, learner.owner, id)).status === "skipped" ? SKIPPED : ASKED_AGAIN, 409);
    if (attempt.id === attemptId) await recordAnswer(env, owner, "recall", zone, now);
  }
  const days = attempt.due_in_days ?? 1;
  return {
    result: revealAttempt(row, attempt),
    schedule: { days, label: `You'll see ${row.concept} again ${when(days)}.` },
    ...(await state(env, learner, owner, now, undefined, session)),
  };
}

/** Skip one question. Its subtopic stays due and no attempt is stored. */
export async function skipRecall(env: Env, owner: string | null, id: string, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  const row = await findRow(env, learner.owner, id);
  await env.DB.batch([finishing(env, row.id), env.DB.prepare("UPDATE recall_questions SET status = 'skipped' WHERE id = ? AND status = 'set'").bind(row.id)]);
  await countDay(env, learner, row.day);
  return state(env, learner, owner, now, undefined, await findSession(env, learner.owner, row.session_id));
}

/** "5 more questions": add to today's set by the same rules, or to a course session when `sessionId` is given. */
export async function moreRecall(env: Env, owner: string | null, zone?: string | null, now = Date.now(), sessionId: string | null = null) {
  const learner = await getLearner(env, owner, zone, now);
  if (sessionId) {
    const session = await findSession(env, learner.owner, sessionId);
    if (!session) throw new AnswerError("That recall session doesn't exist.", 404);
    const rows = await loadSession(env, session);
    const start = (await env.DB.prepare("SELECT COALESCE(MAX(position) + 1, 0) AS n FROM recall_questions WHERE session_id IN (SELECT value FROM json_each(?))").bind(partIds(session)).first<{ n: number }>())!.n;
    const day = await currentDay(env, learner, now);
    // A session belongs to the day it was started on, so it isn't extended into the next one.
    if (session.day !== day) throw new AnswerError("That recall session was on another day. Start a new one.", 409);
    await addToSet(env, learner.owner, session.day, start, await pick(env, learner, owner, day, now, MORE, rows, { courses: sessionCourses(session), fresh: false }), now, session);
    return state(env, learner, owner, now, undefined, session);
  }
  const day = await currentDay(env, learner, now);
  const { rows, source, done } = await daySet(env, learner, owner, day, now);
  if (rows.length || done) {
    const drafts = await pick(env, learner, owner, day, now, MORE, rows, { courses: source.course_ids, fresh: true });
    await addToSet(env, learner.owner, day, await nextPosition(env, learner.owner, day), drafts, now, null, true);
    await followSource(env, learner, owner, now, source);
    await setRecallSkipped(env, learner, day, false);
  }
  return state(env, learner, owner, now);
}

/** "Skip for today" hides recall for the day. `skipped: false` brings it back. */
export async function skipRecallDay(env: Env, owner: string | null, skipped: boolean, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  await setRecallSkipped(env, learner, await currentDay(env, learner, now), skipped);
  return state(env, learner, owner, now);
}

/* Recall this course */

type Availability = { available: boolean; ideas: number; due: number; label: string; reason: string | null };

/** Recall items per course for this learner, and how many of them are due today. */
async function itemCounts(env: Env, learner: Learner, day: string, courseId: string | null = null) {
  const { results } = await env.DB.prepare(
    "SELECT course_id, due_at FROM recall_items WHERE owner = ? AND (? IS NULL OR course_id = ?)",
  ).bind(learner.owner, courseId, courseId).all<{ course_id: string; due_at: number }>();
  const counts = new Map<string, { ideas: number; due: number }>();
  for (const row of results) {
    const entry = counts.get(row.course_id) ?? { ideas: 0, due: 0 };
    entry.ideas++;
    if (localDay(row.due_at, learner.time_zone) <= day) entry.due++;
    counts.set(row.course_id, entry);
  }
  return counts;
}

const NOTHING_PASSED = "Pass a module first. Its ideas can be recalled here once it's done.";

function availability(passed: number, counts: { ideas: number; due: number } | undefined): Availability {
  const ideas = counts?.ideas ?? 0;
  const due = counts?.due ?? 0;
  if (!passed) return { available: false, ideas: 0, due: 0, label: "Nothing to recall yet", reason: NOTHING_PASSED };
  if (!ideas) return { available: false, ideas, due, label: "Nothing to recall yet", reason: "This course's passed modules have no ideas to ask about yet." };
  return { available: true, ideas, due, label: `${plural(ideas, "idea")} from ${plural(passed, "passed module")}${due ? ` · ${due} due` : ""}`, reason: null };
}

/**
 * Whether "Recall this course" can start, with the words to show either way. `null` when the course isn't the
 * learner's. Makes the recall items for newly passed modules, as Today does.
 */
export async function courseRecall(env: Env, owner: string | null, courseId: string, zone?: string | null, now = Date.now()): Promise<Availability | null> {
  const course = await env.DB.prepare(
    "SELECT c.id, (SELECT COUNT(*) FROM modules m WHERE m.course_id = c.id AND m.status = 'passed') AS passed FROM courses c WHERE c.id = ? AND c.owner IS ?",
  ).bind(courseId, owner).first<{ id: string; passed: number }>();
  if (!course) return null;
  const learner = await getLearner(env, owner, zone, now);
  if (course.passed) await seedItems(env, owner, learner.owner, now, courseId);
  const counts = await itemCounts(env, learner, await currentDay(env, learner, now), courseId);
  return availability(course.passed, counts.get(courseId));
}

/** Today's session on exactly these courses that still has a question open, if any. */
async function openSession(env: Env, key: string, day: string, courseIds: string[], several: boolean) {
  const wanted = String([...courseIds].sort());
  return (await openSessions(env, key, day)).find(({ session }) => session.several === several && String(sessionCourses(session)) === wanted)?.session ?? null;
}

/**
 * Start a session on these courses, or carry on with today's open one. Draws from their passed modules only, due
 * ideas first, then the ones fading fastest. `several` holds the name of a session over picked courses.
 * Questions left open on these courses in another session are set aside, so an unfinished one can't hold on to ideas.
 */
async function startSession(env: Env, learner: Learner, owner: string | null, courseIds: string[], several: { title: string } | null, now: number) {
  const key = learner.owner;
  const day = await currentDay(env, learner, now);
  const open = await openSession(env, key, day, courseIds, Boolean(several));
  if (open) {
    // The same courses may have been given a name since.
    if (several && several.title !== open.title) await env.DB.prepare("UPDATE recall_sessions SET title = ? WHERE owner = ? AND group_id = ?").bind(several.title, key, open.id).run();
    return state(env, learner, owner, now, undefined, { ...open, title: several?.title ?? null });
  }

  const list = JSON.stringify(courseIds);
  await env.DB.prepare("UPDATE recall_questions SET status = 'ready' WHERE owner = ? AND day = ? AND session_id IS NOT NULL AND status = 'set' AND course_id IN (SELECT value FROM json_each(?))")
    .bind(key, day, list).run();
  const drafts = await pick(env, learner, owner, day, now, learner.daily_goal, [], { courses: courseIds, fresh: false });
  if (!drafts.length) {
    const asked = await openToday(env, key, day);
    const { results: mine } = await env.DB.prepare("SELECT id FROM recall_items WHERE owner = ? AND course_id IN (SELECT value FROM json_each(?))").bind(key, list).all<{ id: string }>();
    const whose = several ? "These courses'" : "This course's";
    throw new AnswerError(mine.some((item) => asked.has(item.id))
      ? `${whose} ideas are in today's daily recall. Answer them on Today first.`
      : `There are no questions to ask on ${whose.toLowerCase()} ideas yet.`, 409);
  }
  const groupId = several ? crypto.randomUUID() : null;
  const session = asSession(courseIds.map((course_id) => ({ id: crypto.randomUUID(), owner: key, course_id, day, created_at: now, group_id: groupId, title: several?.title ?? null })));
  try {
    // One transaction: if another request claimed any of these ideas first, no session is made.
    await env.DB.batch([
      ...session.parts.map((part) => env.DB.prepare("INSERT INTO recall_sessions (id, owner, course_id, day, created_at, group_id, title) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(part.id, key, part.course_id, day, now, groupId, session.title)),
      ...insertDrafts(env, key, day, 0, drafts, now, session),
    ]);
  } catch (error) {
    console.log(JSON.stringify({ message: "a recall session was started at the same time", error: String(error) }));
    const other = await openSession(env, key, day, courseIds, Boolean(several));
    if (other) return state(env, learner, owner, now, undefined, other);
    throw new AnswerError("Recall was starting somewhere else at the same time. Try again.", 409);
  }
  // Every idea picked was answered somewhere else in the meantime.
  if (!(await loadSession(env, session)).length) throw new AnswerError("These ideas were just answered somewhere else. Try again.", 409);
  return state(env, learner, owner, now, undefined, session);
}

/** "Recall this course". Throws with the reason when there is nothing to ask. */
export async function startCourseRecall(env: Env, owner: string | null, courseId: string, zone?: string | null, now = Date.now()) {
  const found = await courseRecall(env, owner, courseId, zone, now);
  if (!found) throw new AnswerError("Course not found.", 404);
  if (!found.available) throw new AnswerError(found.reason!, 409);
  return startSession(env, await getLearner(env, owner, zone, now), owner, [courseId], null, now);
}

/* Curricula: recall over courses the learner picked (src/curricula.ts) */

/** Thrown when nothing in the picked courses has been passed, with the course to carry on with. */
export class NothingPassed extends AnswerError {
  constructor(message: string, readonly next: { id: string; title: string } | null) {
    super(message, 409);
  }
}

/** Whether recall over several courses can start, and when it can't, why and which of them to carry on with. */
async function reachOf(env: Env, owner: string | null, courseIds: string[], courses: CourseCard[], counts: Awaited<ReturnType<typeof itemCounts>>) {
  const own = courses.filter((c) => courseIds.includes(c.id));
  const sum = { ideas: 0, due: 0 };
  for (const { id } of own) {
    sum.ideas += counts.get(id)?.ideas ?? 0;
    sum.due += counts.get(id)?.due ?? 0;
  }
  const passed = own.reduce((total, c) => total + c.passed, 0);
  const recall = availability(passed, sum);
  if (passed) return { ...recall, next: null };
  const course = (await continueCard(env, owner, own))?.course;
  const next = course ? { id: course.id, title: course.title ?? course.prompt } : null;
  const reason = !own.length ? "Its courses were deleted. Pick others, or delete it."
    : "No modules passed here yet. Pass one, and its ideas can be recalled.";
  return { ...recall, reason, next };
}

/** Recall over a saved curriculum, over courses just picked, or carrying on with today's `session`. Throws with the reason when there is nothing to ask. */
export async function startCurriculumRecall(env: Env, owner: string | null, target: { curriculum_id?: unknown; course_ids?: unknown; session?: unknown }, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  if (target.session !== undefined) {
    const session = typeof target.session === "string" ? await findSession(env, learner.owner, target.session) : null;
    if (!session) throw new AnswerError("That recall session doesn't exist.", 404);
    if (session.day !== (await currentDay(env, learner, now))) throw new AnswerError("That recall session was on another day. Start a new one.", 409);
    return state(env, learner, owner, now, undefined, session);
  }
  const saved = target.curriculum_id === undefined ? null : await findCurriculum(env, owner, target.curriculum_id);
  const courseIds = saved ? [...saved.course_ids].sort() : await checkCourses(env, owner, target.course_ids);
  await seedItems(env, owner, learner.owner, now);
  const courses = await listCourses(env, owner);
  const reach = await reachOf(env, owner, courseIds, courses, await itemCounts(env, learner, await currentDay(env, learner, now)));
  if (!reach.available) throw new NothingPassed(reach.reason!, reach.next);
  const title = saved?.label ?? labelFor(null, courseIds.map((id) => courses.find((c) => c.id === id)).filter((c) => c !== undefined).sort((a, b) => a.created_at - b.created_at));
  return startSession(env, learner, owner, courseIds, { title }, now);
}

/** The curriculum screen: what daily recall draws from, the saved curricula, and every course under its topic. */
export async function curriculaView(env: Env, owner: string | null, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  const listed = await recallCourses(env, owner, zone, now);
  const day = await currentDay(env, learner, now);
  const cards = listed.map((c) => c.course);
  const [saved, source, all, groups, counts, open] = await Promise.all([
    loadCurricula(env, owner), dailySource(env, owner), allCourses(env, owner), courseGroups(env, owner), itemCounts(env, learner, day), openSessions(env, learner.owner, day, cards),
  ]);
  const describe = async (id: string | null, name: string | null, label: string, courseIds: string[]) => ({
    id, name, label, course_ids: courseIds, daily: source.id === id, courses: plural(courseIds.length, "course"),
    recall: await reachOf(env, owner, courseIds, cards, counts),
  });
  return {
    source: { id: source.id, label: source.label },
    unfinished: open[0]?.card ?? null,
    all: await describe(null, null, all.label, all.course_ids).then((d) => (d.course_ids.length ? d : { ...d, recall: { ...d.recall, reason: "Every course is taken out, so with this choice daily recall is off." } })),
    curricula: await Promise.all(saved.map((c) => describe(c.id, c.name, c.label, c.course_ids))),
    groups: grouped(listed, groups),
  };
}

const NO_COURSES_LEFT = "That curriculum has no courses left. Add some to it first.";
type Saving = CurriculumChange & { daily?: unknown };

/** Save a new curriculum (`id` null) or change one. `daily: true` also makes it the source of daily recall. */
export async function saveCurriculum(env: Env, owner: string | null, id: string | null, change: Saving, zone?: string | null, now = Date.now()) {
  if (change.daily !== undefined && typeof change.daily !== "boolean") throw new AnswerError("Pick one of the choices on the screen.", 400);
  if (id !== null && change.daily === true && change.course_ids === undefined && !(await findCurriculum(env, owner, id)).course_ids.length) throw new AnswerError(NO_COURSES_LEFT, 409);
  const learner = await getLearner(env, owner, zone, now);
  const was = await dailySource(env, owner);
  if (id !== null) await updateCurriculum(env, owner, id, change, now);
  const saved = id ?? (await createCurriculum(env, owner, change, now));
  // Written only when asked for, so renaming a curriculum can't undo a choice made in another tab.
  if (change.daily === true) await setDailySource(env, owner, saved);
  else if (change.daily === false) await leaveDailySource(env, owner, saved);
  await followSource(env, learner, owner, now, was);
  return { id: saved, ...(await curriculaView(env, owner, zone, now)) };
}

/** Delete a curriculum. Daily recall goes back to all courses if it was drawing from this one. Its courses stay. */
export async function removeCurriculum(env: Env, owner: string | null, id: string, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  const was = await dailySource(env, owner);
  await deleteCurriculum(env, owner, id);
  await followSource(env, learner, owner, now, was);
  return curriculaView(env, owner, zone, now);
}

/** Delete a course. If that empties the curriculum daily recall draws from, today's set goes back to all courses. */
export async function removeCourse(env: Env, owner: string | null, id: string, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  const day = await currentDay(env, learner, now);
  const was = await dailySource(env, owner);
  // An answer given on the course's own screen may be what finished today's set, and it goes with the course.
  await closeAnswered(env, learner, day, await loadSet(env, learner.owner, day));
  // Another can still arrive before the delete, so the same check runs once more in its transaction.
  await deleteCourse(env, id, owner, [env.DB.prepare(
    `INSERT INTO learner_days (owner, day, recall_done) SELECT r.owner, r.day, 1 FROM recall_questions r
     WHERE r.owner = ? AND r.day = ? AND r.session_id IS NULL AND r.status = 'set'
       AND NOT EXISTS (SELECT 1 FROM recall_questions o WHERE o.owner = r.owner AND o.day = r.day AND o.session_id IS NULL AND o.status = 'set'
         AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.question_id = o.course_question_id))
     LIMIT 1 ON CONFLICT (owner, day) DO UPDATE SET recall_done = 1`,
  ).bind(learner.owner, day)]);
  if (was.id && (await dailySource(env, owner)).id !== was.id) await resetDay(env, learner, owner, now);
}

/* Which courses feed daily recall */

/** The learner's courses, with whether each is in "All your courses", the source daily recall uses unless a curriculum is chosen. */
export async function recallCourses(env: Env, owner: string | null, zone?: string | null, now = Date.now()) {
  const learner = await getLearner(env, owner, zone, now);
  await seedItems(env, owner, learner.owner, now);
  const [courses, counts] = await Promise.all([listCourses(env, owner), itemCounts(env, learner, await currentDay(env, learner, now))]);
  return courses.map((course) => {
    const found = availability(course.passed, counts.get(course.id));
    return {
      id: course.id,
      title: course.title ?? course.prompt,
      included: course.in_recall,
      detail: found.available ? `${plural(found.ideas, "idea")} to recall` : found.label,
      course,
    };
  });
}

type CourseChoice = [id: string, included: boolean];

/**
 * Check a change to which courses feed daily recall: `{ "<course id>": true | false }`. Null if any id isn't one
 * of the learner's courses or a value isn't true or false, so a bad request changes nothing.
 */
export async function checkRecallCourses(env: Env, owner: string | null, change: unknown): Promise<CourseChoice[] | null> {
  if (!change || typeof change !== "object" || Array.isArray(change)) return null;
  const entries = Object.entries(change as Record<string, unknown>);
  if (entries.length > 99 || entries.some(([, on]) => typeof on !== "boolean")) return null;
  if (!entries.length) return [];
  const ids = entries.map(([id]) => id);
  const { results } = await env.DB.prepare(`SELECT id FROM courses WHERE owner IS ? AND id IN (${ids.map(() => "?").join(", ")})`)
    .bind(owner, ...ids).all<{ id: string }>();
  return results.length === ids.length ? (entries as CourseChoice[]) : null;
}

/**
 * Put courses in or take them out of "All your courses". While that is the source, today's set follows at once, as
 * for any change of source (resetDay). While a curriculum is the source, today's set doesn't change.
 */
export async function setRecallCourses(env: Env, owner: string | null, choices: CourseChoice[], zone?: string | null, now = Date.now()) {
  if (!choices.length) return;
  const was = await dailySource(env, owner);
  await env.DB.batch(choices.map(([id, on]) => env.DB.prepare("UPDATE courses SET in_recall = ? WHERE id = ? AND owner IS ?").bind(on ? 1 : 0, id, owner)));
  await followSource(env, await getLearner(env, owner, zone, now), owner, now, was);
}

/* Settings */

/** The recall settings, with what daily recall draws from and the courses in "All your courses". */
export async function recallSettings(env: Env, owner: string | null, zone?: string | null) {
  const learner = await getLearner(env, owner, zone);
  const { id, label } = await dailySource(env, owner);
  return { ...settingsView(learner), recall_source: { id, label }, recall_courses: await recallCourses(env, owner, zone) };
}

/** Change any of the recall settings. `recall_source` is a curriculum's id, or null for all courses. Everything is checked before anything is saved, so a bad request changes nothing. */
export async function changeRecallSettings(env: Env, owner: string | null, change: { daily_goal?: unknown; short_answers?: unknown; recall_courses?: unknown; recall_source?: unknown }, zone?: string | null) {
  const choices = change.recall_courses === undefined ? [] : await checkRecallCourses(env, owner, change.recall_courses);
  if (!choices) throw new AnswerError("Pick from your own courses.", 400);
  const source = change.recall_source;
  if (typeof source === "string" && !(await findCurriculum(env, owner, source)).course_ids.length) throw new AnswerError(NO_COURSES_LEFT, 409);
  if (source !== undefined && source !== null && typeof source !== "string") throw new AnswerError("Pick one of the choices on the screen.", 400);
  const learner = await getLearner(env, owner, zone);
  if (!(await saveSettings(env, learner, change))) throw new AnswerError("Pick one of the choices on the screen.", 400);
  await setRecallCourses(env, owner, choices, zone);
  if (source !== undefined) {
    const was = await dailySource(env, owner);
    await setDailySource(env, owner, source);
    await followSource(env, await getLearner(env, owner, zone), owner, Date.now(), was);
  }
  return recallSettings(env, owner, zone);
}

/** The streak and the 28-day calendar on their own. */
export async function streak(env: Env, owner: string | null, zone?: string | null, now = Date.now()) {
  return streakView(env, await getLearner(env, owner, zone, now), now);
}

/**
 * The learner's own course started from a library course, newest first, with whether it can be recalled.
 * Null if they haven't started it. Shown on the library course's page.
 */
export async function yourCatalogCourse(env: Env, owner: string | null, catalogId: string, zone?: string | null, now = Date.now()) {
  const course = (await listCourses(env, owner)).find((c) => c.catalog_id === catalogId);
  if (!course) return null;
  return { course, recall: (await courseRecall(env, owner, course.id, zone, now))! };
}
