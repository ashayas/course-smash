// Curricula: a learner's own choices of courses, as recall sessions and as the source of daily recall.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AnswerError, deleteCourse } from "../src/agent";
import { setRecallSkipped, getLearner } from "../src/days";
import { NothingPassed, answerRecall, changeRecallSettings, curriculaView, moreRecall, recallSettings, removeCurriculum, saveCurriculum, startCurriculumRecall, today } from "../src/recall";
import { DAY, ZONE, addBank, addCourse, makeEnv, one, rows } from "./world";

type Row = { id: string; course_id: string; origin: string; status: string; session_id: string | null; correct_index: number | null; day: string };
const setRows = (env: Env) => rows<Row>(env, "SELECT * FROM recall_questions WHERE session_id IS NULL ORDER BY position");
const sessionRows = (env: Env, id: string) => rows<Row>(env, "SELECT * FROM recall_questions WHERE session_id = ? ORDER BY position", id);

/** A course with a passed module of `count` ideas, and optionally a module in progress with one new question. */
async function course(env: Env, id: string, count: number, { owner = null as string | null, active = false, passed = true } = {}) {
  const names = Array.from({ length: count }, (_, i) => `${id} idea ${i}`);
  const bank = await addBank(env, `lib-${id}`, 0, names.flatMap((concept, i) => [{ id: `${id}-core-${i}`, concept, tier: "core" as const }, { id: `${id}-more-${i}`, concept }]));
  await addCourse(env, id, owner, `lib-${id}`, [
    ...(passed ? [{ status: "passed" as const, catalogModule: bank, concepts: names, questions: names.map((concept, i) => ({ id: `${id}-q-${i}`, concept, bank: `${id}-core-${i}`, verdict: "correct" as const })) }] : []),
    ...(active || !passed ? [{ status: "active" as const, catalogModule: null, concepts: ["new"], questions: [{ id: `${id}-new`, concept: "new" }] }] : []),
  ], Date.now() - 10 * DAY);
}
async function three() {
  const env = makeEnv();
  await course(env, "a", 8, { active: true });
  await course(env, "b", 8, { active: true });
  await course(env, "c", 8);
  return env;
}
const only = (list: Row[], ...ids: string[]) => list.every((r) => ids.includes(r.course_id));
const rejects = (work: Promise<unknown>, status: number, message: RegExp) =>
  assert.rejects(work, (error) => error instanceof AnswerError && error.status === status && message.test(error.message));

test("save, rename, change and delete a curriculum", async () => {
  const env = await three();
  const made = await saveCurriculum(env, null, null, { course_ids: ["b", "a", "a"] }, ZONE);
  assert.equal(made.curricula.length, 1);
  assert.deepEqual([...made.curricula[0]!.course_ids].sort(), ["a", "b"]);
  assert.match(made.curricula[0]!.label, /^Course [ab] and 1 more$/); // no name needed
  assert.equal(made.curricula[0]!.daily, false);
  assert.equal(made.source.id, null);
  const named = await saveCurriculum(env, null, made.id, { name: "  Platform   exam " }, ZONE);
  assert.equal(named.curricula[0]!.label, "Platform exam");
  assert.equal(named.curricula[0]!.course_ids.length, 2);
  const changed = await saveCurriculum(env, null, made.id, { course_ids: ["c"] }, ZONE);
  assert.deepEqual(changed.curricula[0]!.course_ids, ["c"]);
  assert.equal(changed.curricula[0]!.name, "Platform exam");
  assert.deepEqual((await removeCurriculum(env, null, made.id, ZONE)).curricula, []);
  assert.equal((await rows(env, "SELECT id FROM courses")).length, 3);
});

test("a bad choice saves nothing, and accounts are kept apart", async () => {
  const env = await three();
  await course(env, "hers", 2, { owner: "ana" });
  await rejects(saveCurriculum(env, null, null, { course_ids: [] }, ZONE), 400, /at least one/);
  await rejects(saveCurriculum(env, null, null, { course_ids: ["a", "hers"] }, ZONE), 400, /your own/);
  await rejects(saveCurriculum(env, null, null, { course_ids: "a" }, ZONE), 400, /your own/);
  await rejects(saveCurriculum(env, null, null, { course_ids: ["a"], name: "x".repeat(61) }, ZONE), 400, /name/);
  await rejects(startCurriculumRecall(env, null, { course_ids: ["hers"] }, ZONE), 400, /your own/);
  assert.equal((await rows(env, "SELECT id FROM curricula")).length, 0);
  const { id } = await saveCurriculum(env, "ana", null, { course_ids: ["hers"] }, ZONE);
  await rejects(saveCurriculum(env, null, id, { name: "mine" }, ZONE), 404, /doesn't exist/);
  await rejects(removeCurriculum(env, null, id, ZONE), 404, /doesn't exist/);
  await rejects(startCurriculumRecall(env, null, { curriculum_id: id }, ZONE), 404, /doesn't exist/);
  await rejects(changeRecallSettings(env, null, { recall_source: id }, ZONE), 404, /doesn't exist/);
  assert.equal((await curriculaView(env, "ana", ZONE)).curricula.length, 1);
});

test("a session asks only about passed modules of the picked courses, and is graded like any recall", async () => {
  const env = await three();
  const started = await startCurriculumRecall(env, null, { course_ids: ["b", "a"] }, ZONE);
  assert.equal(started.recall.scope, "curriculum");
  assert.equal(started.recall.course_id, null);
  assert.match(started.recall.source.label, /and 1 more$/);
  const asked = await sessionRows(env, started.recall.session!);
  assert.equal(asked.length, 10);
  assert.ok(only(asked, "a", "b") && asked.every((r) => r.origin !== "course"));
  assert.deepEqual(new Set(asked.map((r) => r.course_id)), new Set(["a", "b"]));
  // The same pick carries on with the session, in any order.
  assert.equal((await startCurriculumRecall(env, null, { course_ids: ["a", "b"] }, ZONE)).recall.session, started.recall.session);
  const { id } = await saveCurriculum(env, null, null, { name: "Exam", course_ids: ["a", "b"] }, ZONE);
  const named = await startCurriculumRecall(env, null, { curriculum_id: id }, ZONE);
  assert.deepEqual([named.recall.session, named.recall.source.label], [started.recall.session, "Exam"]);

  const row = asked.find((r) => r.id === started.recall.question!.id)!;
  const answer = await answerRecall(env, null, row.id, String(row.correct_index), ZONE);
  assert.equal(answer.result.verdict, "correct");
  assert.ok(answer.schedule);
  assert.equal(answer.streak.today.answered, 1);
  assert.equal(answer.recall.session, started.recall.session);
  const more = await moreRecall(env, null, ZONE, Date.now(), started.recall.session);
  assert.equal(more.recall.total, 15);
  assert.ok(only(await sessionRows(env, started.recall.session!), "a", "b"));
});

test("as the source of daily recall, a curriculum gives the day's set exactly its courses", async () => {
  const env = await three();
  // Taken out of "All your courses", which a curriculum doesn't look at.
  await changeRecallSettings(env, null, { recall_courses: { c: false } }, ZONE);
  const { id, source } = await saveCurriculum(env, null, null, { name: "Exam", course_ids: ["b", "c"], daily: true }, ZONE);
  assert.deepEqual(source, { id, label: "Exam" });
  const day = await today(env, null, ZONE);
  assert.deepEqual(day.recall.source, { id, label: "Exam" });
  assert.match(day.recall.lead, /questions from Exam\./);
  const set = await setRows(env);
  assert.ok(only(set, "b", "c") && set.some((r) => r.course_id === "c"));
  assert.ok(set.some((r) => r.origin === "course")); // new questions still mix in, from its courses
  assert.ok(only(await setRows(env).then(async () => (await moreRecall(env, null, ZONE), setRows(env))), "b", "c"));

  const back = await changeRecallSettings(env, null, { recall_source: null }, ZONE);
  assert.deepEqual(back.recall_source, { id: null, label: "2 of your 3 courses" });
  assert.ok(only(await setRows(env), "a", "b"));
});

test("changing the source part-way keeps the answers and fills the set up again", async () => {
  const env = await three();
  const { recall } = await today(env, null, ZONE);
  const first = (await setRows(env)).find((r) => r.id === recall.question!.id)!;
  await answerRecall(env, null, first.id, "0", ZONE);
  const other = first.course_id === "c" ? "b" : "c";
  await saveCurriculum(env, null, null, { course_ids: [other], daily: true }, ZONE);
  const set = await setRows(env);
  assert.equal(set.filter((r) => r.status === "answered").length, 1);
  assert.ok(only(set.filter((r) => r.status === "set"), other));
  assert.ok(set.length > 1);
  assert.equal((await today(env, null, ZONE)).recall.answered, 1);
});

test("a finished day stays finished when the source changes", async () => {
  const env = await three();
  await today(env, null, ZONE);
  await env.DB.prepare("UPDATE recall_questions SET status = 'skipped'").run();
  await saveCurriculum(env, null, null, { course_ids: ["c"], daily: true }, ZONE);
  const { recall } = await today(env, null, ZONE);
  assert.equal(recall.status, "done");
  assert.equal(recall.total, 10);
});

test("the on and off switches older apps send don't touch the day while a curriculum is the source", async () => {
  const env = await three();
  await saveCurriculum(env, null, null, { course_ids: ["b", "c"], daily: true }, ZONE);
  await today(env, null, ZONE);
  const before = await setRows(env);
  const settings = await changeRecallSettings(env, null, { recall_courses: { b: false } }, ZONE);
  assert.equal(settings.recall_courses.find((c) => c.id === "b")!.included, false);
  assert.deepEqual(await setRows(env), before);
});

test("nothing passed says why and offers the course to carry on with", async () => {
  const env = await three();
  await course(env, "fresh", 0, { passed: false });
  await assert.rejects(startCurriculumRecall(env, null, { course_ids: ["fresh"] }, ZONE), (error) =>
    error instanceof NothingPassed && error.next?.id === "fresh" && /No modules passed here yet/.test(error.message));
  const saved = await saveCurriculum(env, null, null, { name: "Later", course_ids: ["fresh"], daily: true }, ZONE);
  assert.equal(saved.curricula[0]!.recall.available, false);
  assert.equal(saved.curricula[0]!.recall.next?.id, "fresh");
  const day = await today(env, null, ZONE);
  assert.equal(day.recall.status, "empty");
  assert.match(day.recall.lead, /Nothing in Later has been passed yet/);
  assert.equal(day.continue!.course.id, "fresh");
});

test("deleted courses leave a curriculum, and an empty one hands daily recall back to all courses", async () => {
  const env = await three();
  const { id } = await saveCurriculum(env, null, null, { name: "Exam", course_ids: ["b", "c"], daily: true }, ZONE);
  await deleteCourse(env, "b", null);
  assert.deepEqual((await curriculaView(env, null, ZONE)).curricula[0]!.course_ids, ["c"]);
  await deleteCourse(env, "c", null);
  const view = await curriculaView(env, null, ZONE);
  assert.deepEqual(view.source, { id: null, label: "All your courses" });
  assert.match(view.curricula[0]!.recall.reason!, /deleted/);
  assert.equal((await today(env, null, ZONE)).recall.status, "ready");
  await rejects(changeRecallSettings(env, null, { recall_source: id }, ZONE), 409, /no courses left/);
  // Filling it again doesn't make it the source again by itself.
  assert.equal((await saveCurriculum(env, null, id, { course_ids: ["a"] }, ZONE)).source.id, null);
});

test("deleting one course of a session keeps the others' questions and answers", async () => {
  const env = await three();
  const { recall } = await startCurriculumRecall(env, null, { course_ids: ["a", "b"] }, ZONE);
  const session = (await one<{ course_id: string }>(env, "SELECT * FROM recall_sessions"))!;
  const kept = session.course_id === "a" ? "b" : "a";
  const mine = (await sessionRows(env, recall.session!)).filter((r) => r.course_id === kept);
  await answerRecall(env, null, mine[0]!.id, "0", ZONE);
  // Another account can't move or delete anything.
  await deleteCourse(env, session.course_id, "ana");
  assert.equal((await one<{ course_id: string }>(env, "SELECT * FROM recall_sessions"))!.course_id, session.course_id);
  await deleteCourse(env, session.course_id, null);
  assert.deepEqual((await sessionRows(env, recall.session!)).map((r) => r.id), mine.map((r) => r.id));
  assert.equal((await rows(env, "SELECT id FROM recall_attempts")).length, 1);
  await deleteCourse(env, kept, null);
  assert.equal((await rows(env, "SELECT id FROM recall_sessions")).length, 0);
});

test("the picker groups courses by topic, then track, with the learner's own last, and a regroup changes no curriculum", async () => {
  const env = await three();
  await addCourse(env, "own", null, null, [{ status: "active", catalogModule: null, concepts: ["x"], questions: [] }], Date.now());
  const { id } = await saveCurriculum(env, null, null, { course_ids: ["a", "own"] }, ZONE);
  const topic = async (n: number, name: string, courses: string[]) => {
    await env.DB.prepare("DELETE FROM topics").run();
    await env.DB.prepare("INSERT INTO topics (id, name, summary, centroid, created_at) VALUES (?, ?, 's', x'00', 1)").bind(n, name).run();
    for (const c of courses) await env.DB.prepare("INSERT INTO course_embeddings (course_id, hash, vector, topic_id, updated_at) VALUES (?, 'h', x'00', ?, 1) ON CONFLICT (course_id) DO UPDATE SET topic_id = excluded.topic_id").bind(c, n).run();
  };
  const titles = async () => (await curriculaView(env, null, ZONE)).groups.map((g) => [g.title, g.courses.map((c) => c.id).sort().join()]);
  await topic(1, "Clusters", ["lib-a", "lib-b"]);
  assert.deepEqual(await titles(), [["Clusters", "a,b"], ["Kubernetes", "c"], ["Courses you made", "own"]]);
  await topic(1, "Something else", ["lib-c"]);
  assert.deepEqual(await titles(), [["Kubernetes", "a,b"], ["Something else", "c"], ["Courses you made", "own"]]);
  assert.deepEqual([...(await curriculaView(env, null, ZONE)).curricula.find((c) => c.id === id)!.course_ids].sort(), ["a", "own"]);
});

test("a skipped day stays skipped when the source changes", async () => {
  const env = await three();
  const { day } = await today(env, null, ZONE);
  await setRecallSkipped(env, await getLearner(env, null, ZONE), day, true);
  await saveCurriculum(env, null, null, { course_ids: ["a"], daily: true }, ZONE);
  assert.equal((await today(env, null, ZONE)).recall.status, "skipped");
  assert.equal((await recallSettings(env, null, ZONE)).recall_source.label, "Course a");
});
