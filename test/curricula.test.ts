// Curricula: a learner's own choices of courses, as recall sessions and as the source of daily recall.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AnswerError, answerQuestion, deleteCourse } from "../src/agent";
import { findCurriculum, updateCurriculum } from "../src/curricula";
import { setRecallSkipped, getLearner } from "../src/days";
import { NothingPassed, answerRecall, changeRecallSettings, curriculaView, moreRecall, recallSettings, removeCourse, removeCurriculum, skipRecall, saveCurriculum, startCourseRecall, startCurriculumRecall, today } from "../src/recall";
import { DAY, ZONE, addBank, addCourse, makeEnv, one, rows } from "./world";

type Row = { id: string; course_id: string; origin: string; status: string; session_id: string | null; correct_index: number | null; day: string };
// 'ready' is a question set aside by a change of source.
const setRows = (env: Env) => rows<Row>(env, "SELECT * FROM recall_questions WHERE session_id IS NULL AND status != 'ready' ORDER BY position");
const sessionRows = (env: Env, id: string) =>
  rows<Row>(env, "SELECT * FROM recall_questions WHERE session_id IN (SELECT id FROM recall_sessions WHERE id = ? OR group_id = ?) AND status != 'ready' ORDER BY position", id, id);
const state = (list: Row[]) => list.map((r) => [r.id, r.status]);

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

test("a save that leaves the name out can't undo a rename arriving at the same moment", async () => {
  const env = await three();
  const { id } = await saveCurriculum(env, null, null, { name: "Exam", course_ids: ["a"] }, ZONE);
  const slow = { ...env, DB: Object.assign(Object.create(env.DB), {
    prepare: (sql: string) => env.DB.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      await updateCurriculum(env, null, id, { name: "Finals" });
      return env.DB.batch(statements);
    },
  }) };
  await updateCurriculum(slow, null, id, {});
  assert.equal((await findCurriculum(env, null, id)).name, "Finals");
  await updateCurriculum(slow, null, id, { course_ids: ["b"] });
  const after = await findCurriculum(env, null, id);
  assert.equal(after.name, "Finals");
  assert.deepEqual(after.course_ids, ["b"]);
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

test("deleting one course of a session keeps the others' questions and answers, and the rest can be carried on with", async () => {
  const env = await three();
  const { id } = await saveCurriculum(env, null, null, { name: "Exam", course_ids: ["a", "b"] }, ZONE);
  const { recall } = await startCurriculumRecall(env, null, { curriculum_id: id }, ZONE);
  const mine = (await sessionRows(env, recall.session!)).filter((r) => r.course_id === "b");
  await answerRecall(env, null, mine[0]!.id, "0", ZONE);
  // A plain delete, as any version of the Worker does it.
  await env.DB.prepare("DELETE FROM courses WHERE id = 'a'").run();
  assert.deepEqual((await sessionRows(env, recall.session!)).map((r) => r.id), mine.map((r) => r.id));
  assert.equal((await rows(env, "SELECT id FROM recall_attempts")).length, 1);
  const again = await startCurriculumRecall(env, null, { curriculum_id: id }, ZONE);
  assert.equal(again.recall.session, recall.session);
  assert.equal(again.recall.answered, 1);
});

test("an unfinished session doesn't hold on to its ideas, and can be found again", async () => {
  const env = makeEnv();
  await course(env, "a", 3);
  await course(env, "b", 4);
  const both = await startCurriculumRecall(env, null, { course_ids: ["a", "b"] }, ZONE);
  assert.equal(both.recall.total, 7);
  const day = await today(env, null, ZONE);
  assert.equal(day.unfinished?.session, both.recall.session);
  assert.equal(day.unfinished?.left, "7 questions left");
  assert.equal((await startCurriculumRecall(env, null, { session: day.unfinished!.session }, ZONE)).recall.total, 7);
  // Picking one of the courses takes its ideas over, and leaves the rest where they were.
  const one = await startCurriculumRecall(env, null, { course_ids: ["a"] }, ZONE);
  assert.equal(one.recall.total, 3);
  assert.equal((await sessionRows(env, both.recall.session!)).length, 4);
  assert.equal((await startCourseRecall(env, null, "b", ZONE)).recall.total, 4);
  await rejects(startCurriculumRecall(env, "ana", { session: both.recall.session }, ZONE), 404, /doesn't exist/);
});

test("switching to a curriculum with nothing to ask can be undone, and doesn't count the day early", async () => {
  const env = await three();
  const { recall } = await today(env, null, ZONE);
  await course(env, "fresh", 0, { passed: false }); // after the set was made, so none of it is in there
  await answerRecall(env, null, recall.question!.id, "0", ZONE);
  const before = state(await setRows(env));
  await saveCurriculum(env, null, null, { name: "Later", course_ids: ["fresh"], daily: true }, ZONE);
  const empty = await today(env, null, ZONE);
  assert.match(empty.recall.lead, /Nothing in Later has been passed yet/);
  assert.equal(empty.streak.today.counted, false);
  await changeRecallSettings(env, null, { recall_source: null }, ZONE);
  assert.deepEqual(state(await setRows(env)), before);
});

test("switching there and back keeps the set at its size", async () => {
  const env = await three();
  await today(env, null, ZONE);
  const { id } = await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  for (const source of [null, id, null, id, null]) {
    await changeRecallSettings(env, null, { recall_source: source }, ZONE);
    const set = await setRows(env);
    assert.equal(set.length, source ? 9 : 10); // b has eight ideas and one new question
    assert.ok(!source || only(set, "b"));
    const open = set.map((r) => (r as Row & { item_id: string | null }).item_id).filter(Boolean);
    assert.equal(new Set(open).size, open.length);
  }
});

test("an answer already being graded when the source changes is still stored", async () => {
  const env = await three();
  const { recall } = await today(env, null, ZONE);
  const row = (await setRows(env)).find((r) => r.id === recall.question!.id)!;
  await saveCurriculum(env, null, null, { course_ids: [row.course_id === "c" ? "b" : "c"], daily: true }, ZONE);
  const { result, streak } = await answerRecall(env, null, row.id, "0", ZONE);
  assert.ok(result.verdict);
  assert.equal(streak.today.answered, 1);
  assert.equal((await today(env, null, ZONE)).recall.answered, 1);
});

test("a course question answered on the course screen stays in the day when the source changes", async () => {
  const env = await three();
  await today(env, null, ZONE);
  const fresh = (await setRows(env)).find((r) => r.origin === "course")! as Row & { course_question_id: string };
  await env.DB.prepare("UPDATE recall_questions SET status = 'skipped' WHERE id != ?").bind(fresh.id).run();
  await answerQuestion(env, fresh.course_question_id, "0", null, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["c"], daily: true }, ZONE);
  const { recall } = await today(env, null, ZONE);
  assert.deepEqual([recall.status, recall.answered, recall.total], ["done", 1, 10]);
});

test("a set being built while the source changes ends up on the new source", async () => {
  const env = await three();
  const { batch } = env.DB;
  let switched = false;
  env.DB.batch = (async (statements: D1PreparedStatement[]) => {
    if (!switched && statements.some((s) => (s as unknown as { sql: string }).sql.includes("INSERT INTO recall_questions"))) {
      switched = true;
      await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
    }
    return batch.call(env.DB, statements);
  }) as typeof env.DB.batch;
  const { recall } = await today(env, null, ZONE);
  assert.ok(switched);
  assert.notEqual(recall.source.id, null); // the label goes with the questions
  assert.ok(only(await setRows(env), "b"));
  assert.equal(recall.question!.course!.id, "b");
});

test("with every course taken out, the picker says daily recall is off", async () => {
  const env = await three();
  await changeRecallSettings(env, null, { recall_courses: { a: false, b: false, c: false } }, ZONE);
  const { all } = await curriculaView(env, null, ZONE);
  assert.match(all.recall.reason!, /daily recall is off/);
  assert.equal((await today(env, null, ZONE)).recall.off, true);
});

test("renaming a curriculum leaves the choice of source alone", async () => {
  const env = await three();
  const a = await saveCurriculum(env, null, null, { course_ids: ["a"], daily: true }, ZONE);
  const b = await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  assert.equal((await saveCurriculum(env, null, a.id, { name: "A", daily: false }, ZONE)).source.id, b.id);
  assert.equal((await saveCurriculum(env, null, a.id, { name: "AA" }, ZONE)).source.id, b.id);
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

/** Answer everything open in today's set. */
async function finish(env: Env) {
  let { recall } = await today(env, null, ZONE);
  while (recall.question) recall = (await answerRecall(env, null, recall.question.id, "0", ZONE)).recall;
  return today(env, null, ZONE);
}

test("finishing a small curriculum counts the day, and changing back doesn't reopen it", async () => {
  const env = makeEnv();
  await course(env, "a", 2);
  await course(env, "b", 2);
  const a = await saveCurriculum(env, null, null, { course_ids: ["a"], daily: true }, ZONE);
  await today(env, null, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  const done = await finish(env);
  assert.deepEqual([done.recall.status, done.recall.answered, done.streak.today.counted], ["done", 2, true]);
  await course(env, "c", 2);
  const c = await saveCurriculum(env, null, null, { course_ids: ["a", "c"] }, ZONE);
  for (const id of [a.id, c.id, null, a.id]) {
    await changeRecallSettings(env, null, { recall_source: id }, ZONE);
    assert.equal((await today(env, null, ZONE)).recall.status, "done");
  }
});

test("saving a curriculum that isn't the source leaves a finished day alone after the goal goes up", async () => {
  const env = await three();
  await changeRecallSettings(env, null, { daily_goal: 5 }, ZONE);
  await today(env, null, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  assert.equal((await finish(env)).recall.status, "done");
  await changeRecallSettings(env, null, { daily_goal: 10 }, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["c"] }, ZONE);
  assert.equal((await today(env, null, ZONE)).recall.status, "done");
});

test("an idea open on two screens is graded once, whichever answers first", async () => {
  for (const [first, second] of [[0, 1], [1, 0]] as const) {
    const env = makeEnv();
    await course(env, "a", 1);
    const picked = await startCurriculumRecall(env, null, { course_ids: ["a"] }, ZONE);
    const own = await startCourseRecall(env, null, "a", ZONE);
    const ids = [picked.recall.question!.id, own.recall.question!.id];
    await answerRecall(env, null, ids[first]!, "0", ZONE);
    await rejects(answerRecall(env, null, ids[second]!, "0", ZONE), 409, /already answered this idea/);
    assert.equal((await rows(env, "SELECT id FROM recall_attempts")).length, 1);
    assert.equal((await today(env, null, ZONE)).streak.today.answered, 1);
  }
});

/** Run `work` just before the first batch whose SQL has `text` in it. */
function before(env: Env, text: string, work: () => Promise<unknown>) {
  const { batch } = env.DB;
  let ran = false;
  env.DB.batch = (async (statements: D1PreparedStatement[]) => {
    if (!ran && statements.some((s) => (s as unknown as { sql: string }).sql.includes(text))) {
      ran = true;
      await work();
    }
    return batch.call(env.DB, statements);
  }) as typeof env.DB.batch;
}

test("an answer stored while another session takes its idea over still counts once", async () => {
  const env = makeEnv();
  await course(env, "a", 1);
  const picked = await startCurriculumRecall(env, null, { course_ids: ["a"] }, ZONE);
  let own = picked;
  const sent = Date.now() - 1000; // the answer was sent before the second session started
  before(env, "INSERT INTO recall_attempts", async () => { own = await startCourseRecall(env, null, "a", ZONE); });
  await answerRecall(env, null, picked.recall.question!.id, "0", ZONE, sent);
  await rejects(answerRecall(env, null, own.recall.question!.id, "0", ZONE), 409, /already answered this idea/);
  assert.equal((await rows(env, "SELECT id FROM recall_attempts")).length, 1);

  // The other way round: the answer lands after the new session picked the idea, and before it is stored.
  const other = makeEnv();
  await course(other, "a", 1);
  const first = await startCurriculumRecall(other, null, { course_ids: ["a"] }, ZONE);
  before(other, "INSERT INTO recall_questions", () => answerRecall(other, null, first.recall.question!.id, "0", ZONE));
  await startCourseRecall(other, null, "a", ZONE).catch(() => null);
  assert.equal((await rows(other, "SELECT id FROM recall_questions WHERE status = 'set'")).length, 0);
});

test("a source changed while Today is loading gives questions and a label that agree", async () => {
  const env = await three();
  const a = await saveCurriculum(env, null, null, { name: "Only A", course_ids: ["a"], daily: true }, ZONE);
  const b = await saveCurriculum(env, null, null, { name: "Only B", course_ids: ["b"] }, ZONE);
  await today(env, null, ZONE);
  // The new source is stored, and the set hasn't followed yet.
  await env.DB.prepare("UPDATE learners SET curriculum_id = ? WHERE curriculum_id = ?").bind(b.id, a.id).run();
  const { recall } = await today(env, null, ZONE);
  assert.equal(recall.source.label, "Only B");
  assert.equal((await setRows(env)).find((r) => r.id === recall.question!.id)!.course_id, "b");
});

test("deleting the daily curriculum's last course brings back what was set aside", async () => {
  const env = await three();
  const { recall } = await today(env, null, ZONE);
  await answerRecall(env, null, recall.question!.id, "0", ZONE);
  await course(env, "last", 0, { passed: false });
  await saveCurriculum(env, null, null, { course_ids: ["last"], daily: true }, ZONE);
  assert.equal((await today(env, null, ZONE)).recall.total, 1);
  await removeCourse(env, null, "last", ZONE);
  const day = await today(env, null, ZONE);
  assert.deepEqual([day.recall.status, day.recall.answered, day.recall.total], ["ready", 1, 10]);
});

test("a finished day stays finished when its course is deleted, and a late answer to a question set aside is stored", async () => {
  const env = makeEnv();
  await course(env, "a", 2);
  await course(env, "b", 2);
  const a = await saveCurriculum(env, null, null, { course_ids: ["a"], daily: true }, ZONE);
  const { recall } = await today(env, null, ZONE);
  before(env, "INSERT INTO recall_attempts", async () => {
    await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
    assert.equal((await finish(env)).recall.status, "done");
    await changeRecallSettings(env, null, { recall_source: a.id }, ZONE);
  });
  assert.ok((await answerRecall(env, null, recall.question!.id, "0", ZONE)).result.verdict);
  assert.equal((await today(env, null, ZONE)).streak.today.answered, 3);

  const other = makeEnv();
  await course(other, "a", 2);
  await course(other, "b", 2);
  await today(other, null, ZONE);
  await saveCurriculum(other, null, null, { course_ids: ["b"], daily: true }, ZONE);
  await finish(other);
  await removeCourse(other, null, "b", ZONE);
  const day = await today(other, null, ZONE);
  assert.deepEqual([day.recall.status, day.recall.lead], ["done", "Recall done for today."]);
  assert.equal(day.recall.more_available, true);
  assert.equal((await moreRecall(other, null, ZONE)).recall.status, "ready");
});

test("trying a curriculum already answered in full, and going back, keeps the rest of the set", async () => {
  const env = makeEnv();
  await course(env, "a", 1);
  await course(env, "b", 8);
  await today(env, null, ZONE);
  const [one] = (await setRows(env)).filter((r) => r.course_id === "a");
  await answerRecall(env, null, one!.id, "0", ZONE);
  const total = (await setRows(env)).length;
  await saveCurriculum(env, null, null, { course_ids: ["a"], daily: true }, ZONE);
  assert.match((await today(env, null, ZONE)).recall.lead, /^Nothing more to ask from Course a today/); // not "Recall done"
  await changeRecallSettings(env, null, { recall_source: null }, ZONE);
  const { recall } = await today(env, null, ZONE);
  assert.deepEqual([recall.status, recall.answered, recall.total], ["ready", 1, total]);
});

test("a day finished in another tab while the source changes stays finished", async () => {
  const env = makeEnv();
  await course(env, "a", 2);
  await course(env, "b", 2);
  const a = await saveCurriculum(env, null, null, { course_ids: ["a"], daily: true }, ZONE);
  await today(env, null, ZONE);
  const both = await saveCurriculum(env, null, null, { course_ids: ["a", "b"] }, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  const last = (await today(env, null, ZONE)).recall.question!.id;
  const next = (await answerRecall(env, null, last, "0", ZONE)).recall.question!.id;
  // Just before the first question set aside comes back, the learner answers the last open one.
  const { prepare } = env.DB;
  let ran = false;
  env.DB.prepare = ((sql: string) => {
    const statement = prepare.call(env.DB, sql);
    if (ran || !sql.startsWith("UPDATE OR IGNORE recall_questions")) return statement;
    ran = true;
    const { bind } = statement;
    statement.bind = ((...values: unknown[]) => {
      const bound = bind.call(statement, ...values);
      const { run } = bound;
      bound.run = (async () => { await answerRecall(env, null, next, "0", ZONE); return run.call(bound); }) as typeof bound.run;
      return bound;
    }) as typeof statement.bind;
    return statement;
  }) as typeof env.DB.prepare;
  await changeRecallSettings(env, null, { recall_source: both.id }, ZONE);
  assert.ok(ran);
  assert.equal((await today(env, null, ZONE)).recall.status, "done");
  await changeRecallSettings(env, null, { recall_source: a.id }, ZONE);
  assert.equal((await today(env, null, ZONE)).recall.status, "done");
});

test("questions added to a finished day follow the source, whoever added them", async () => {
  const env = await three();
  await changeRecallSettings(env, null, { daily_goal: 5 }, ZONE);
  const a = await saveCurriculum(env, null, null, { course_ids: ["a"], daily: true }, ZONE);
  await finish(env);
  assert.equal((await moreRecall(env, null, ZONE)).recall.status, "ready");
  await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  assert.ok(only((await setRows(env)).filter((r) => r.status === "set"), "b"));
  assert.equal((await today(env, null, ZONE)).recall.status, "done");
  assert.equal((await moreRecall(env, null, ZONE)).recall.source.id !== a.id, true);
  assert.ok(only((await setRows(env)).filter((r) => r.status === "set"), "b"));
});

test("a last question answered on the course screen finishes the day, even if the course is deleted next", async () => {
  const env = await three();
  await today(env, null, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  const fresh = (await setRows(env)).find((r) => r.origin === "course")! as Row & { course_question_id: string };
  for (const r of (await setRows(env)).filter((r) => r.status === "set" && r.id !== fresh.id)) await skipRecall(env, null, r.id, ZONE);
  await answerQuestion(env, fresh.course_question_id, "0", null, ZONE);
  await removeCourse(env, null, "b", ZONE);
  assert.equal((await today(env, null, ZONE)).recall.status, "done");
});

test("an answer on the course screen just before the course is deleted still finishes the day", async () => {
  const env = await three();
  await today(env, null, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  const fresh = (await setRows(env)).find((r) => r.origin === "course")! as Row & { course_question_id: string };
  for (const r of (await setRows(env)).filter((r) => r.status === "set" && r.id !== fresh.id)) await skipRecall(env, null, r.id, ZONE);
  before(env, "DELETE FROM courses", () => answerQuestion(env, fresh.course_question_id, "0", null, ZONE));
  await removeCourse(env, null, "b", ZONE);
  assert.equal((await today(env, null, ZONE)).recall.status, "done");
});

test("saving a curriculum that isn't the source leaves an unfinished set at its size", async () => {
  const env = await three();
  await changeRecallSettings(env, null, { daily_goal: 5 }, ZONE);
  await today(env, null, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["b"], daily: true }, ZONE);
  await changeRecallSettings(env, null, { daily_goal: 10 }, ZONE);
  await saveCurriculum(env, null, null, { course_ids: ["c"] }, ZONE);
  assert.equal((await today(env, null, ZONE)).recall.total, 5);
});

test("the words for a set cut short fit the source", async () => {
  const env = await three();
  const { recall } = await today(env, null, ZONE);
  await answerRecall(env, null, recall.question!.id, "0", ZONE);
  await changeRecallSettings(env, null, { recall_courses: { a: false, b: false, c: false } }, ZONE);
  assert.doesNotMatch((await today(env, null, ZONE)).recall.lead, /Nothing more to ask/);
  assert.match((await today(env, null, ZONE)).recall.lead, /Every course is turned off/);
});
