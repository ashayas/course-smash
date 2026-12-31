// A curriculum is a learner's own choice of courses to recall together, saved with an optional name.
//
// - It holds course ids. Topics and tracks only group the courses on the picker, so rebuilding topics can't change it.
// - Daily recall draws from one source at a time: a curriculum, using exactly its courses, or "All your courses",
//   which is every course but the ones the learner has taken out (courses.in_recall).
// - A deleted course leaves its curricula. A curriculum with no courses left can't be a source, so daily recall
//   goes back to all courses.
import { AnswerError, TRACKS, privateBankId } from "./agent";
import { ownerKey } from "./days";

const MAX_CURRICULA = 50;
const MAX_COURSES = 99;
const MAX_NAME = 60;
const MADE = "Courses you made";

type Member = { id: string; title: string | null; prompt: string };
export type Curriculum = { id: string; name: string | null; course_ids: string[]; label: string };
/** What daily recall draws from. `id` is null for "All your courses". */
export type Source = { id: string | null; label: string; course_ids: string[] };

export function labelFor(name: string | null, courses: Member[]) {
  if (name) return name;
  if (!courses.length) return "No courses left";
  const first = courses[0]!.title ?? courses[0]!.prompt.slice(0, MAX_NAME);
  return courses.length === 1 ? first : `${first} and ${courses.length - 1} more`;
}

export async function loadCurricula(env: Env, owner: string | null): Promise<Curriculum[]> {
  const key = ownerKey(owner);
  const [{ results: found }, { results: members }] = await Promise.all([
    env.DB.prepare("SELECT id, name FROM curricula WHERE owner = ? ORDER BY created_at").bind(key).all<{ id: string; name: string | null }>(),
    env.DB.prepare(
      `SELECT m.curriculum_id, c.id, c.title, c.prompt FROM curriculum_courses m JOIN curricula k ON k.id = m.curriculum_id
       JOIN courses c ON c.id = m.course_id WHERE k.owner = ? ORDER BY c.created_at, c.id`,
    ).bind(key).all<Member & { curriculum_id: string }>(),
  ]);
  return found.map(({ id, name }) => {
    const courses = members.filter((m) => m.curriculum_id === id);
    return { id, name, course_ids: courses.map((c) => c.id), label: labelFor(name, courses) };
  });
}

export async function dailySource(env: Env, owner: string | null): Promise<Source> {
  const chosen = await env.DB.prepare("SELECT curriculum_id AS id FROM learners WHERE owner = ?").bind(ownerKey(owner)).first<{ id: string | null }>();
  if (chosen?.id) {
    const curriculum = (await loadCurricula(env, owner)).find((c) => c.id === chosen.id);
    if (curriculum?.course_ids.length) return { id: curriculum.id, label: curriculum.label, course_ids: curriculum.course_ids };
  }
  return allCourses(env, owner);
}

/** The "All your courses" source: every course but the ones taken out of it. */
export async function allCourses(env: Env, owner: string | null): Promise<Source> {
  const { results } = await env.DB.prepare("SELECT id, in_recall FROM courses WHERE owner IS ?").bind(owner).all<{ id: string; in_recall: number }>();
  const on = results.filter((c) => c.in_recall);
  return { id: null, label: on.length === results.length ? "All your courses" : `${on.length} of your ${results.length} courses`, course_ids: on.map((c) => c.id) };
}

/** The chosen course ids, without repeats and in a fixed order. Throws unless every one is the learner's own. */
export async function checkCourses(env: Env, owner: string | null, value: unknown): Promise<string[]> {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string")) throw new AnswerError("Pick from your own courses.", 400);
  const ids = [...new Set(value as string[])].sort();
  if (!ids.length) throw new AnswerError("Pick at least one course.", 400);
  if (ids.length > MAX_COURSES) throw new AnswerError(`Pick up to ${MAX_COURSES} courses.`, 400);
  const found = await env.DB.prepare("SELECT COUNT(*) AS n FROM courses WHERE owner IS ? AND id IN (SELECT value FROM json_each(?))")
    .bind(owner, JSON.stringify(ids)).first<{ n: number }>();
  if (found?.n !== ids.length) throw new AnswerError("Pick from your own courses.", 400);
  return ids;
}

function checkName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : null;
  if (name === null || name.length > MAX_NAME) throw new AnswerError(`Keep the name under ${MAX_NAME + 1} characters.`, 400);
  return name || null;
}

export async function findCurriculum(env: Env, owner: string | null, id: unknown): Promise<Curriculum> {
  const found = typeof id === "string" ? (await loadCurricula(env, owner)).find((c) => c.id === id) : undefined;
  if (!found) throw new AnswerError("That curriculum doesn't exist.", 404);
  return found;
}

const memberInsert = (env: Env, id: string, owner: string | null, courseIds: string[]) =>
  env.DB.prepare("INSERT INTO curriculum_courses (curriculum_id, course_id) SELECT ?, id FROM courses WHERE owner IS ? AND id IN (SELECT value FROM json_each(?))")
    .bind(id, owner, JSON.stringify(courseIds));

export type CurriculumChange = { name?: unknown; course_ids?: unknown };

export async function createCurriculum(env: Env, owner: string | null, change: CurriculumChange, now = Date.now()): Promise<string> {
  const name = checkName(change.name);
  const courseIds = await checkCourses(env, owner, change.course_ids);
  const key = ownerKey(owner);
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM curricula WHERE owner = ?").bind(key).first<{ n: number }>();
  if (count!.n >= MAX_CURRICULA) throw new AnswerError(`You can keep ${MAX_CURRICULA} curricula. Delete one first.`, 409);
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO curricula (id, owner, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").bind(id, key, name, now, now),
    memberInsert(env, id, owner, courseIds),
  ]);
  return id;
}

/** Change the name, the courses or both. What is left out stays. */
export async function updateCurriculum(env: Env, owner: string | null, id: string, change: CurriculumChange, now = Date.now()) {
  await findCurriculum(env, owner, id);
  const name = change.name === undefined ? null : checkName(change.name);
  const courseIds = change.course_ids === undefined ? null : await checkCourses(env, owner, change.course_ids);
  await env.DB.batch([
    // A name that was left out is not read and written back: that could undo a rename arriving at the same moment.
    change.name === undefined
      ? env.DB.prepare("UPDATE curricula SET updated_at = ? WHERE id = ?").bind(now, id)
      : env.DB.prepare("UPDATE curricula SET name = ?, updated_at = ? WHERE id = ?").bind(name, now, id),
    // One that lost all its courses, and with them its place as the source, doesn't take that place back when courses
    // are added to it again.
    ...(courseIds ? [env.DB.prepare("UPDATE learners SET curriculum_id = NULL WHERE curriculum_id = ? AND NOT EXISTS (SELECT 1 FROM curriculum_courses WHERE curriculum_id = ?)").bind(id, id)] : []),
    ...(courseIds ? [env.DB.prepare("DELETE FROM curriculum_courses WHERE curriculum_id = ?").bind(id), memberInsert(env, id, owner, courseIds)] : []),
  ]);
}

export async function deleteCurriculum(env: Env, owner: string | null, id: string) {
  await findCurriculum(env, owner, id);
  await env.DB.prepare("DELETE FROM curricula WHERE id = ? AND owner = ?").bind(id, ownerKey(owner)).run();
}

/** Choose what daily recall draws from. The learner's row must exist (getLearner makes it). */
export const setDailySource = (env: Env, owner: string | null, id: string | null) =>
  env.DB.prepare("UPDATE learners SET curriculum_id = ? WHERE owner = ?").bind(id, ownerKey(owner)).run();

/** The heading each course sits under on the picker: its topic, else its library track, else "Courses you made". */
export async function courseGroups(env: Env, owner: string | null) {
  const { results } = await env.DB.prepare(
    `SELECT c.id, t.name AS topic, k.track FROM courses c
     LEFT JOIN course_embeddings e ON e.course_id = COALESCE(c.catalog_id, ? || c.id) LEFT JOIN topics t ON t.id = e.topic_id
     LEFT JOIN catalog_courses k ON k.id = c.catalog_id WHERE c.owner IS ?`,
  ).bind(privateBankId(""), owner).all<{ id: string; topic: string | null; track: string | null }>();
  return new Map(results.map((r) => [r.id, r.topic ?? (r.track ? (TRACKS[r.track] ?? r.track) : MADE)]));
}

/** Courses under their headings, by name, with the learner's own ungrouped courses last. */
export function grouped<T extends { id: string }>(courses: T[], groups: Map<string, string>) {
  const byTitle = new Map<string, T[]>();
  for (const course of courses) {
    const title = groups.get(course.id) ?? MADE;
    byTitle.set(title, [...(byTitle.get(title) ?? []), course]);
  }
  return [...byTitle].map(([title, list]) => ({ title, courses: list }))
    .sort((a, b) => Number(a.title === MADE) - Number(b.title === MADE) || a.title.localeCompare(b.title));
}

/** Go back to all courses, if daily recall draws from this curriculum. */
export const leaveDailySource = (env: Env, owner: string | null, id: string) =>
  env.DB.prepare("UPDATE learners SET curriculum_id = NULL WHERE owner = ? AND curriculum_id = ?").bind(ownerKey(owner), id).run();
