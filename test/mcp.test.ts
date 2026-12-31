// The recall tools over MCP, through a real client and an in-memory transport.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { getLearner } from "../src/days";
import { createMcpServer } from "../src/mcp";
import { DAY, ZONE, addBank, addCourse, makeEnv, one, rows, usualLearner } from "./world";

type Row = { id: string; course_id: string; origin: string; kind: string; status: string; correct_index: number | null; session_id: string | null };
const findRow = async (env: Env, id: string) => (await one<Row>(env, "SELECT * FROM recall_questions WHERE id = ?", id))!;

async function connect(env: Env, owner: string | null = null) {
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await createMcpServer(env, owner).connect(theirs);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(mine);
  const raw = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { error: Boolean(result.isError), text: (result.content as { text: string }[])[0]!.text };
  };
  return {
    client,
    /** Call a tool that should work, and read its JSON. */
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const result = await raw(name, args);
      assert.equal(result.error, false, result.text);
      return JSON.parse(result.text);
    },
    /** Call a tool that should refuse, and read why. */
    refuse: async (name: string, args: Record<string, unknown> = {}) => {
      const result = await raw(name, args);
      assert.equal(result.error, true, result.text);
      return result.text;
    },
  };
}

/** A finished course with `count` subtopics, all multiple choice. */
async function wideCourse(env: Env, count: number, owner: string | null = null) {
  const names = Array.from({ length: count }, (_, i) => `idea ${i}`);
  const bank = await addBank(env, "wide", 0, names.flatMap((concept, i) => [{ id: `w-core-${i}`, concept, tier: "core" as const }, { id: `w-more-${i}`, concept }]));
  await addCourse(env, "wide-course", owner, "wide", [{ status: "passed", catalogModule: bank, concepts: names, questions: names.map((concept, i) => ({ id: `wq-${i}`, concept, bank: `w-core-${i}`, verdict: "correct" as const })) }], Date.now() - 10 * DAY);
}

const keys = (value: unknown): string[] =>
  value && typeof value === "object" ? Object.entries(value).flatMap(([key, inner]) => [...(Array.isArray(value) ? [] : [key]), ...keys(inner)]) : [];
const right = (question: { options: { letter: string; text: string }[] }) => question.options.find((o) => o.text === "right")!.letter;

test("the recall tools are listed beside the ones that were there", async () => {
  const { client } = await connect(makeEnv());
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.deepEqual(names, [
    "create_course", "list_library", "similar_library_courses", "start_library_course", "list_courses", "get_stats", "get_course", "answer_question", "advance_course",
    "get_daily_recall", "answer_recall_question", "skip_recall_question", "skip_recall_day", "more_recall_questions", "start_recall_session", "list_curricula", "save_curriculum", "delete_curriculum", "get_recall_settings", "update_recall_settings", "get_streak",
  ]);
  assert.match(client.getInstructions()!, /wait for the learner/);
});

test("a day's set, start to finish, with no key shown before an answer", async () => {
  const env = makeEnv();
  await usualLearner(env, Date.now() - 10 * DAY);
  await env.DB.prepare("UPDATE questions SET why = 'You were shaky on gamma, so here it is from another angle.'").run();
  const { call } = await connect(env);
  let view = await call("get_daily_recall");
  assert.equal(view.recall.status, "ready");
  assert.equal(view.continue.course_id, "c1");
  assert.equal(view.streak.current, 0);
  const total = view.recall.progress.total;
  assert.equal(total, 5);
  let answered = 0;
  while (view.recall.question) {
    const { question } = view.recall;
    // The only right-answer fields are in `result`, for the question just answered.
    assert.ok(!keys({ recall: view.recall, streak: view.streak }).some((k) => /correct_(index|option)|reference|source_url/.test(k)));
    assert.ok(!JSON.stringify(view.recall).includes("Because"));
    assert.ok(!JSON.stringify(question).includes("shaky on"));
    assert.ok(!("concept" in question) && !("detail" in question));
    assert.equal(question.kind, "mcq");
    assert.equal(question.number, answered + 1);
    const wrong = answered === 0;
    const pick = wrong ? question.options.find((o: { text: string }) => o.text !== "right").letter : right(question);
    view = await call("answer_recall_question", { question_id: question.question_id, response: pick });
    answered++;
    assert.equal(view.result.verdict, wrong ? "incorrect" : "correct");
    assert.deepEqual(view.result.correct_option, { letter: right(question), text: "right" });
    assert.match(view.result.feedback, /^Because/);
    // A course question follows its course, so only a recalled idea has a date.
    const { origin } = await findRow(env, question.question_id);
    if (origin === "course") assert.equal(view.comes_back, null);
    else assert.match(view.comes_back.label, /^You'll see .+ again /);
    assert.equal(view.recall.progress.answered, answered);
    assert.equal(view.recall.progress.left, total - answered);
  }
  assert.equal(answered, total);
  assert.equal(view.recall.status, "done");
  assert.equal(view.streak.current, 1);
  assert.equal(view.streak.today.counted, true);
});

test("multiple choice takes a letter or the option's text, and refuses a number", async () => {
  const env = makeEnv();
  await wideCourse(env, 6);
  const { call, refuse } = await connect(env);
  let { recall } = await call("get_daily_recall");
  for (const response of ["1", "0", "Z", "", "A or B"]) {
    assert.match(await refuse("answer_recall_question", { question_id: recall.question.question_id, response }), /letter of the option/);
  }
  assert.equal((await rows(env, "SELECT id FROM recall_attempts")).length, 0);
  for (const say of [(l: string) => l.toLowerCase(), (l: string) => `${l})`, (l: string) => `(${l})`, () => "right"]) {
    const view = await call("answer_recall_question", { question_id: recall.question.question_id, response: say(right(recall.question)) });
    assert.equal(view.result.verdict, "correct");
    recall = view.recall;
  }
});

test("a letter wins over an option whose text is a letter, and numeric options still need a letter", async () => {
  const env = makeEnv();
  await wideCourse(env, 6);
  const { call, refuse } = await connect(env);
  const set = (id: string, options: string[]) => env.DB.prepare("UPDATE recall_questions SET options = ?, correct_index = 1 WHERE id = ?").bind(JSON.stringify(options), id).run();
  const first = (await call("get_daily_recall")).recall.question.question_id;
  await set(first, ["B", "A", "D", "C"]);
  const letters = await call("answer_recall_question", { question_id: first, response: "B" });
  assert.equal(letters.result.verdict, "correct");
  const second = letters.recall.question.question_id;
  await set(second, ["12", "6", "4", "8"]);
  assert.match(await refuse("answer_recall_question", { question_id: second, response: "4" }), /letter of the option/);
  assert.equal((await call("answer_recall_question", { question_id: second, response: "B" })).result.verdict, "correct");
});

test("a course question answered in the course first is reported as already answered", async () => {
  const env = makeEnv();
  await usualLearner(env, Date.now() - 10 * DAY);
  const { call } = await connect(env);
  await call("get_daily_recall");
  const row = (await one<Row & { course_question_id: string }>(env, "SELECT * FROM recall_questions WHERE origin = 'course'"))!;
  await call("answer_question", { question_id: row.course_question_id, response: "1" });
  const late = await call("answer_recall_question", { question_id: row.id, response: "A" });
  assert.equal(late.result.already_answered, true);
  assert.equal(late.result.verdict, "incorrect");
});

test("of two answers sent together, the one that wasn't graded says so", async () => {
  const env = makeEnv();
  await wideCourse(env, 6);
  const [a, b] = [await connect(env), await connect(env)];
  const { question } = (await a.call("get_daily_recall")).recall;
  const wrong = question.options.find((o: { text: string }) => o.text !== "right").letter;
  const both = await Promise.all([
    a.call("answer_recall_question", { question_id: question.question_id, response: right(question) }),
    b.call("answer_recall_question", { question_id: question.question_id, response: wrong }),
  ]);
  assert.equal(both[0].result.verdict, both[1].result.verdict);
  assert.equal(both.filter((r) => r.result.already_answered).length, 1);
});

test("a client that sends no zone can't put back one another device just changed", async () => {
  const env = makeEnv();
  await getLearner(env, null, ZONE, Date.now() - DAY);
  // The phone's change lands between this call's read of the learner and its write.
  const { prepare } = env.DB;
  let raced = false;
  env.DB.prepare = (sql: string) => {
    if (!raced && sql.startsWith("UPDATE learners SET time_zone")) {
      raced = true;
      const phone = prepare.call(env.DB, "UPDATE learners SET time_zone = 'America/Vancouver'");
      const ours = prepare.call(env.DB, sql);
      return { bind: (...values: unknown[]) => ({ run: async () => { await phone.run(); return ours.bind(...values).run(); } }) } as unknown as D1PreparedStatement;
    }
    return prepare.call(env.DB, sql);
  };
  await getLearner(env, null);
  assert.ok(raced);
  assert.equal((await one<{ time_zone: string }>(env, "SELECT time_zone FROM learners"))!.time_zone, "America/Vancouver");
});

test("a second answer isn't graded, and says so", async () => {
  const env = makeEnv();
  await wideCourse(env, 6);
  const { call } = await connect(env);
  const { question } = (await call("get_daily_recall")).recall;
  const first = await call("answer_recall_question", { question_id: question.question_id, response: right(question) });
  assert.equal(first.result.already_answered, false);
  const wrong = question.options.find((o: { text: string }) => o.text !== "right").letter;
  const second = await call("answer_recall_question", { question_id: question.question_id, response: wrong });
  assert.equal(second.result.already_answered, true);
  assert.equal(second.result.verdict, "correct");
  assert.equal(second.recall.progress.answered, 1);
});

test("a short answer goes to the grader as written, and isn't saved when grading fails", async (t) => {
  const env = makeEnv();
  await wideCourse(env, 6);
  const { call, refuse } = await connect(env);
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => { sent.push(init.body); throw new Error("no network in tests"); });
  const { question } = (await call("get_daily_recall")).recall;
  await env.DB.prepare("UPDATE recall_questions SET kind = 'short', options = NULL, correct_index = NULL WHERE id = ?").bind(question.question_id).run();
  assert.equal((await call("get_daily_recall")).recall.question.options, null);
  // Nothing here reaches a model, so reaching the grader is what fails. A letter is an answer like any other.
  assert.match(await refuse("answer_recall_question", { question_id: question.question_id, response: "B" }), /couldn't grade/);
  assert.equal(JSON.parse(sent[0]!).state.learner_answer, "B");
  assert.equal((await findRow(env, question.question_id)).status, "set");
});

test("skip a question, skip the day, and undo it", async () => {
  const env = makeEnv();
  await wideCourse(env, 6);
  const { call, refuse } = await connect(env);
  const first = (await call("get_daily_recall")).recall.question;
  const skipped = await call("skip_recall_question", { question_id: first.question_id });
  assert.equal(skipped.recall.progress.marks[0], "skipped");
  const next = skipped.recall.question.question_id;
  assert.notEqual(next, first.question_id);
  assert.match(await refuse("answer_recall_question", { question_id: first.question_id, response: "A" }), /skipped that question/);

  const off = await call("skip_recall_day");
  assert.equal(off.recall.status, "skipped");
  assert.equal(off.recall.question, null);
  assert.equal((await call("get_daily_recall")).recall.question, null);
  const back = await call("skip_recall_day", { skipped: false });
  assert.equal(back.recall.status, "ready");
  assert.equal(back.recall.question.question_id, next);
});

test("more questions after the set, and one course on its own", async () => {
  const env = makeEnv();
  await wideCourse(env, 22);
  const { call, refuse } = await connect(env);
  let view = await call("get_daily_recall");
  while (view.recall.question) view = await call("skip_recall_question", { question_id: view.recall.question.question_id });
  assert.equal(view.recall.status, "done");
  assert.equal(view.recall.more_available, true);
  const more = await call("more_recall_questions");
  assert.equal(more.recall.progress.total, 15);
  assert.equal(more.recall.status, "ready");

  const session = await call("start_recall_session", { course_id: "wide-course" });
  assert.equal(session.recall.scope, "course");
  assert.ok(session.recall.session_id);
  const after = await call("answer_recall_question", { question_id: session.recall.question.question_id, response: right(session.recall.question) });
  assert.equal(after.recall.session_id, session.recall.session_id);
  assert.equal((await call("start_recall_session", { course_id: "wide-course" })).recall.session_id, session.recall.session_id);
  const longer = await call("more_recall_questions", { session_id: session.recall.session_id });
  assert.equal(longer.recall.session_id, session.recall.session_id);
  assert.ok(longer.recall.progress.total > session.recall.progress.total);

  assert.match(await refuse("start_recall_session", { course_id: "nope" }), /Course not found/);
  assert.match(await refuse("more_recall_questions", { session_id: "nope" }), /doesn't exist/);
  await refuse("more_recall_questions", { session_id: "" }); // Not a request for today's set.
});

test("settings are read and changed, and a bad change saves nothing", async () => {
  const env = makeEnv();
  await usualLearner(env, Date.now() - 10 * DAY);
  await wideCourse(env, 6);
  const { call, refuse } = await connect(env);
  const before = await call("get_recall_settings");
  assert.equal(before.daily_goal, 10);
  assert.deepEqual(before.courses.map((c: { included: boolean }) => c.included), [true, true]);

  await refuse("update_recall_settings", { daily_goal: 7 });
  assert.match(await refuse("update_recall_settings", { daily_goal: 5, courses: [{ course_id: "nope", included: false }] }), /your own courses/);
  assert.deepEqual(await call("get_recall_settings"), before);

  const after = await call("update_recall_settings", { daily_goal: 5, courses: [{ course_id: "c1", included: false }] });
  assert.equal(after.daily_goal, 5);
  assert.equal(after.short_answers, true);
  assert.equal(after.courses.find((c: { course_id: string }) => c.course_id === "c1").included, false);
  const { recall } = await call("get_daily_recall");
  assert.equal(recall.progress.total, 5);
  assert.equal(recall.question.course.id, "wide-course");
  assert.equal((await call("update_recall_settings", { short_answers: false })).daily_goal, 5);
});

test("the streak comes with its 28-day calendar", async () => {
  const env = makeEnv();
  await wideCourse(env, 6);
  const { call } = await connect(env);
  const view = await call("get_streak");
  assert.equal(view.calendar.length, 28);
  assert.equal(view.week.length, 7);
  assert.equal(view.calendar.at(-1).state, "today");
});

test("no tool changes the stored time zone", async () => {
  const env = makeEnv();
  await wideCourse(env, 22);
  // Long enough ago that the next read writes the learner's row again.
  await getLearner(env, null, ZONE, Date.now() - DAY);
  const { call } = await connect(env);
  const { question } = (await call("get_daily_recall")).recall;
  const next = (await call("answer_recall_question", { question_id: question.question_id, response: "A" })).recall.question;
  await call("skip_recall_question", { question_id: next.question_id });
  await call("skip_recall_day");
  await call("more_recall_questions");
  await call("start_recall_session", { course_id: "wide-course" });
  await call("update_recall_settings", { short_answers: false });
  await call("get_streak");
  await call("get_stats");
  assert.equal((await call("get_recall_settings")).time_zone, ZONE);
  assert.equal((await one<{ time_zone: string }>(env, "SELECT time_zone FROM learners"))!.time_zone, ZONE);
});

test("another account can't reach a learner's recall", async () => {
  const env = makeEnv();
  await wideCourse(env, 6, "ana");
  const ana = await connect(env, "ana");
  const { question } = (await ana.call("get_daily_recall")).recall;
  const ben = await connect(env, "ben");
  assert.equal((await ben.call("get_daily_recall")).recall.status, "empty");
  assert.match(await ben.refuse("answer_recall_question", { question_id: question.question_id, response: "A" }), /doesn't exist/);
  assert.match(await ben.refuse("skip_recall_question", { question_id: question.question_id }), /doesn't exist/);
  assert.match(await ben.refuse("start_recall_session", { course_id: "wide-course" }), /not found/);
  assert.match(await ben.refuse("update_recall_settings", { courses: [{ course_id: "wide-course", included: false }] }), /your own courses/);
});

test("math options are answered by letter or as shown, and the first answer isn't called a repeat", async () => {
  const env = makeEnv();
  await wideCourse(env, 6);
  const stored = JSON.stringify(["O(n)", "O(n^2)", "O(1)", "O(n^3)"]);
  for (const table of ["questions", "catalog_questions"]) await env.DB.prepare(`UPDATE ${table} SET options = ?, correct_index = 1 WHERE kind = 'mcq'`).bind(stored).run();
  const { call } = await connect(env);
  let { question } = (await call("get_daily_recall")).recall;
  for (const by of ["letter", "text"] as const) {
    const right = question.options.find((o: { text: string }) => o.text === "\\(O(n^2)\\)");
    assert.ok(right, JSON.stringify(question.options));
    const view = await call("answer_recall_question", { question_id: question.question_id, response: right[by] });
    assert.equal(view.result.verdict, "correct");
    assert.equal(view.result.response, right.text);
    assert.deepEqual(view.result.correct_option, right);
    assert.equal(view.result.already_answered, false);
    question = view.recall.question;
  }
});

test("curricula: pick, save, use for daily recall, recall, change and delete", async () => {
  const env = makeEnv();
  await usualLearner(env, Date.now() - 10 * DAY);
  await wideCourse(env, 8);
  const { call, refuse } = await connect(env);
  const empty = await call("list_curricula");
  assert.deepEqual([empty.daily_recall_draws_from.curriculum_id, empty.curricula, empty.unfinished_session], [null, [], null]);
  const all = empty.courses_by_topic.flatMap((g: { courses: { course_id: string }[] }) => g.courses.map((c) => c.course_id)).sort();
  assert.deepEqual(all, [...empty.all_courses.course_ids].sort());

  await refuse("save_curriculum", { name: "No courses" });
  assert.match(await refuse("save_curriculum", { course_ids: ["nope"] }), /your own courses/);
  const saved = await call("save_curriculum", { name: "Exam", course_ids: ["wide-course"], use_for_daily_recall: true });
  const id = saved.saved_curriculum_id;
  assert.deepEqual(saved.daily_recall_draws_from, { curriculum_id: id, label: "Exam" });
  const day = await call("get_daily_recall");
  assert.deepEqual(day.recall.draws_from, { curriculum_id: id, label: "Exam" });
  assert.equal(day.recall.question.course.id, "wide-course");
  assert.deepEqual((await call("get_recall_settings")).daily_recall_draws_from, { curriculum_id: id, label: "Exam" });

  // Renaming leaves the courses and the source alone.
  const renamed = await call("save_curriculum", { curriculum_id: id, name: "Finals" });
  assert.deepEqual([renamed.curricula[0].name, renamed.curricula[0].course_ids, renamed.curricula[0].used_for_daily_recall], ["Finals", ["wide-course"], true]);
  assert.equal((await call("update_recall_settings", { draw_from: "all" })).daily_recall_draws_from.curriculum_id, null);
  assert.equal((await call("update_recall_settings", { daily_goal: 5 })).daily_recall_draws_from.curriculum_id, null);
  assert.equal((await call("update_recall_settings", { draw_from: id })).daily_recall_draws_from.curriculum_id, id);
  assert.match(await refuse("update_recall_settings", { draw_from: "nope" }), /doesn't exist/);
  assert.equal((await call("delete_curriculum", { curriculum_id: id })).daily_recall_draws_from.curriculum_id, null);
  assert.match(await refuse("delete_curriculum", { curriculum_id: id }), /doesn't exist/);
});

test("a session over a curriculum or picked courses shows no key, and can be carried on with", async () => {
  const env = makeEnv();
  await usualLearner(env, Date.now() - 10 * DAY);
  await wideCourse(env, 8);
  const { call, refuse } = await connect(env);
  for (const args of [{}, { course_id: "c1", course_ids: ["c1"] }]) assert.match(await refuse("start_recall_session", args), /exactly one/);
  const { saved_curriculum_id: id } = await call("save_curriculum", { name: "Both", course_ids: ["c1", "wide-course"] });
  const started = await call("start_recall_session", { curriculum_id: id });
  assert.deepEqual([started.recall.scope, started.recall.draws_from], ["curriculum", { label: "Both" }]);
  assert.ok(!keys(started).some((k) => /correct_(index|option)|reference|source_url|concept/.test(k)));
  const { session_id, question } = started.recall;
  const { correct_index } = await findRow(env, question.question_id);
  const answered = await call("answer_recall_question", { question_id: question.question_id, response: String.fromCharCode(65 + correct_index!) });
  assert.deepEqual([answered.result.verdict, answered.recall.session_id], ["correct", session_id]);
  assert.equal((await call("list_curricula")).unfinished_session.session_id, session_id);
  assert.equal((await call("start_recall_session", { session_id })).recall.progress.answered, 1);
  assert.equal((await call("start_recall_session", { course_ids: ["wide-course", "c1"] })).recall.session_id, session_id);
});

test("nothing passed names the course to carry on with, and accounts are kept apart", async () => {
  const env = makeEnv();
  await wideCourse(env, 4);
  await addCourse(env, "new-course", null, null, [{ status: "active", catalogModule: null, concepts: ["x"], questions: [{ id: "x-q", concept: "x" }] }], Date.now());
  const { call, refuse } = await connect(env);
  assert.match(await refuse("start_recall_session", { course_ids: ["new-course"] }), /No modules passed here yet.*course_id new-course/);
  const { saved_curriculum_id: id } = await call("save_curriculum", { course_ids: ["wide-course"] });
  await getLearner(env, "ben", ZONE);
  const ben = await connect(env, "ben");
  assert.deepEqual((await ben.call("list_curricula")).curricula, []);
  for (const [tool, args] of [["start_recall_session", { curriculum_id: id }], ["save_curriculum", { curriculum_id: id, name: "mine" }], ["delete_curriculum", { curriculum_id: id }], ["update_recall_settings", { draw_from: id }]] as const) {
    assert.match(await ben.refuse(tool, args), /doesn't exist/);
  }
});

test("save_curriculum refuses what it can't save, and clears a name or the daily source when asked", async () => {
  const env = makeEnv();
  await wideCourse(env, 4);
  const { call, refuse } = await connect(env);
  await refuse("save_curriculum", { curriculum_id: "", name: "Exam", course_ids: ["wide-course"], use_for_daily_recall: true });
  assert.match(await refuse("save_curriculum", { name: "Exam" }), /Send course_ids/);
  assert.equal((await rows(env, "SELECT id FROM curricula")).length, 0);
  const { saved_curriculum_id: id } = await call("save_curriculum", { name: "Exam", course_ids: ["wide-course"], use_for_daily_recall: true });
  const plain = await call("save_curriculum", { curriculum_id: id, name: "", use_for_daily_recall: false });
  assert.deepEqual([plain.curricula[0].name, plain.daily_recall_draws_from.curriculum_id], [null, null]);
  // One that has lost its last course can't be the source, by either tool.
  await env.DB.prepare("DELETE FROM courses WHERE id = 'wide-course'").run();
  assert.match(await refuse("save_curriculum", { curriculum_id: id, name: "Kept?", use_for_daily_recall: true }), /no courses left/);
  assert.match(await refuse("update_recall_settings", { draw_from: id }), /no courses left/);
  assert.equal((await call("list_curricula")).curricula[0].name, null);
});

test("sessions: five more, taken over by a later one, another day, another account", async () => {
  const env = makeEnv();
  await usualLearner(env, Date.now() - 10 * DAY);
  await wideCourse(env, 14);
  const { call, refuse } = await connect(env);
  const first = await call("start_recall_session", { course_ids: ["wide-course"] });
  const id = first.recall.session_id;
  assert.equal((await call("more_recall_questions", { session_id: id })).recall.progress.total, 14);
  await getLearner(env, "ben", ZONE);
  const ben = await connect(env, "ben");
  assert.match(await ben.refuse("start_recall_session", { session_id: id }), /doesn't exist/);
  assert.match(await ben.refuse("more_recall_questions", { session_id: id }), /doesn't exist/);
  assert.match(await ben.refuse("start_recall_session", { course_ids: ["wide-course"] }), /your own courses/);
  assert.match(await ben.refuse("save_curriculum", { course_ids: ["wide-course"] }), /your own courses/);
  assert.match(await ben.refuse("answer_recall_question", { question_id: first.recall.question.question_id, response: "A" }), /doesn't exist/);

  await call("start_recall_session", { course_id: "wide-course" });
  const left = await call("start_recall_session", { session_id: id });
  assert.deepEqual([left.recall.status, left.recall.question], ["empty", null]);
  assert.match(left.recall.message, /moved to one you started later/);
  await env.DB.prepare("UPDATE recall_sessions SET day = '2020-01-01'").run();
  assert.match(await refuse("start_recall_session", { session_id: id }), /another day/);
});
