// The same agent, exposed over MCP so any MCP client (opencode, for one) can drive it.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AnswerError, advance, answerQuestion, catalogCourse, courseView, createCourse, learnerStats, listCatalog, listCourses, similarCatalogCourses, startCatalogCourse } from "./agent";
import { GOALS } from "./days";
import { NothingPassed, answerRecall, changeRecallSettings, curriculaView, moreRecall, recallChoices, recallSettings, removeCurriculum, saveCurriculum, skipRecall, skipRecallDay, startCourseRecall, startCurriculumRecall, streak, today } from "./recall";

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const failure = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

/** Run a tool, turning a message meant for the learner into a tool error. */
async function attempt(work: () => Promise<unknown>) {
  try {
    return text(await work());
  } catch (error) {
    if (error instanceof NothingPassed && error.next) return failure(`${error.message} The course to carry on with is ${error.next.title} (course_id ${error.next.id}).`);
    if (error instanceof AnswerError) return failure(error.message);
    throw error;
  }
}

/* Recall, as a model reads it: the same state the apps get, without the pictures. No time zone is passed to
   src/recall.ts from here, because MCP clients don't send one. The zone stored by the learner's web app or phone
   is used, and is never changed. */

type TodayView = Awaited<ReturnType<typeof today>>;
type Recall = TodayView["recall"];

// Options are lettered, so "2" can't be read as both the second option and index 2.
const letter = (index: number) => String.fromCharCode(65 + index);
const lettered = (options: string[]) => options.map((option, i) => ({ letter: letter(i), text: option }));

function recallForModel(recall: Recall) {
  const { status, lead, scope, source, session, course_id, total, answered, correct, marks, more_available, coming_back } = recall;
  // The subtopic's name is left out until the answer, because it can give the answer away. A course question's
  // `why` can name it too.
  // A skipped day has no question to ask until the skip is undone.
  const q = status === "skipped" ? null : recall.question;
  return {
    status, message: lead, scope, // A session is named by what it was started on, which can be a curriculum, picked courses or one course.
    draws_from: scope === "day" ? { curriculum_id: source.id, label: source.label } : { label: source.label }, session_id: session, course_id,
    progress: { total, answered, correct, left: marks.filter((m) => m === "open").length, marks },
    more_available,
    question: q && {
      question_id: q.id, number: q.number, kind: q.kind, prompt: q.prompt, options: q.options && lettered(q.options),
      figure_svg: q.figure, figure_alt: q.figure_alt, why: q.new ? null : q.why, new: q.new, last_seen_days: q.last_seen_days,
      course: q.course && { id: q.course.id, title: q.course.title ?? q.course.prompt },
    },
    coming_back,
  };
}

const streakForModel = ({ current, label, rest_label, longest, today }: TodayView["streak"]) => ({ current, label, rest_label, longest, today });
const stateForModel = (state: Pick<TodayView, "streak" | "recall">) => ({ recall: recallForModel(state.recall), streak: streakForModel(state.streak) });

function settingsForModel({ daily_goal, short_answers, time_zone, goals, recall_courses, recall_source }: Awaited<ReturnType<typeof recallSettings>>) {
  return { daily_goal, daily_goal_choices: goals, short_answers, time_zone, daily_recall_draws_from: { curriculum_id: recall_source.id, label: recall_source.label }, courses: recall_courses.map(({ id, title, included, detail }) => ({ course_id: id, title, included, detail })) };
}

const unfinishedForModel = (unfinished: TodayView["unfinished"]) => unfinished && { session_id: unfinished.session, label: unfinished.label, left: unfinished.left };

function curriculaForModel({ source, unfinished, all, curricula, groups }: Awaited<ReturnType<typeof curriculaView>>) {
  const row = ({ label, courses, course_ids, daily, recall }: typeof all) =>
    ({ label, courses, course_ids, used_for_daily_recall: daily, has_ideas_to_recall: recall.available, detail: recall.available ? recall.label : recall.reason, next_course: recall.next && { course_id: recall.next.id, title: recall.next.title } });
  return {
    daily_recall_draws_from: { curriculum_id: source.id, label: source.label },
    unfinished_session: unfinishedForModel(unfinished),
    curricula: curricula.map((c) => ({ curriculum_id: c.id, name: c.name, ...row(c) })),
    all_courses: row(all),
    courses_by_topic: groups.map((g) => ({ topic: g.title, courses: g.courses.map(({ id, title, detail }) => ({ course_id: id, title, detail })) })),
  };
}

/**
 * A multiple-choice answer as the index the grader takes: from its letter, or else the option's own text. Null if it
 * is neither. A bare whole number is always refused, even when it is an option's text, since it could mean a position.
 */
function choiceIndex(options: string[], response: string) {
  const said = response.trim();
  const match = said.match(/^\(?([a-z])[).]?$/i);
  const index = match ? match[1]!.toUpperCase().charCodeAt(0) - 65 : -1;
  if (index >= 0 && index < options.length) return index;
  const exact = /^\d+$/.test(said) ? -1 : options.indexOf(said);
  return exact >= 0 ? exact : null;
}

const RECALL_RULES =
  "Ask one question at a time: show the prompt and every option with its letter (if it has a figure, describe what figure_svg shows, with every label and number on it, because the learner can't see it), then stop and wait for the learner's own answer. " +
  "Never answer for them, suggest an answer, or hint before they have answered.";

const INSTRUCTIONS =
  "Course Smash teaches through courses and a short daily recall. To run daily recall, call get_daily_recall, ask its question, wait for the learner's reply, " +
  `send that reply with answer_recall_question, tell them the verdict and feedback, then ask the next question it returns. ${RECALL_RULES}`;

/** `owner` is the signed-in account, null for admin. Every tool is scoped to it. */
export function createMcpServer(env: Env, owner: string | null): McpServer {
  const server = new McpServer({ name: "coursesmash", version: "1.2.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "create_course",
    {
      description: "Build a new course from a natural-language description of what the learner wants to learn. Returns the course and its first questions. Takes up to a minute or two.",
      inputSchema: { prompt: z.string().min(3).max(2000).describe("What the learner wants to learn, and why") },
    },
    async ({ prompt }) => {
      const id = await createCourse(env, prompt, owner);
      const result = await advance(env, id, owner);
      if (result.status === "error") return failure(`${result.error} Course id: ${id}. Call advance_course to retry.`);
      return text(await courseView(env, id, owner));
    },
  );

  server.registerTool(
    "list_library",
    { description: "List the ready-made library courses (AI engineering, Kubernetes, inference engineering, identity and integrations, cybersecurity, systems design, robotics and hardware, AI policy) with their tracks, semantic topics, levels and question counts." },
    async () => {
      const { courses } = await listCatalog(env);
      return text(courses.map(({ id, track_title, title, summary, level, modules, questions, topic }) => ({ id, track: track_title, topic, title, summary, level, modules, questions })));
    },
  );

  server.registerTool(
    "similar_library_courses",
    {
      description: "Library courses closest in meaning to a library course, closest first, with a similarity from 0 to 1. Empty with pending: true while the course is still being embedded.",
      inputSchema: { library_id: z.string().describe("An id from list_library") },
    },
    async ({ library_id }) => {
      const view = await similarCatalogCourses(env, library_id);
      if (!view) return failure("That course isn't in the library. Call list_library.");
      return text({ pending: view.pending, courses: view.courses.map(({ id, title, summary, topic, track_title, similarity }) => ({ id, title, summary, topic, track: track_title, similarity })) });
    },
  );

  server.registerTool(
    "start_library_course",
    {
      description: "Start a library course for the learner. Faster than create_course because the outline and questions already exist. Returns the course and its first questions.",
      inputSchema: {
        library_id: z.string().describe("An id from list_library"),
        goal: z.string().max(1000).optional().describe("What the learner wants out of it. It sets how well they must know each module."),
      },
    },
    async ({ library_id, goal }) => {
      if (!(await catalogCourse(env, library_id))) return failure("That course isn't in the library. Call list_library.");
      const id = (await startCatalogCourse(env, library_id, goal ?? "", owner))!;
      const result = await advance(env, id, owner);
      if (result.status === "error") return failure(`${result.error} Course id: ${id}. Call advance_course to retry.`);
      return text(await courseView(env, id, owner));
    },
  );

  server.registerTool("list_courses", { description: "List all courses with their progress." }, async () => text(await listCourses(env, owner)));
  server.registerTool(
    "get_stats",
    { description: "How the learner is doing: totals, a 30-day activity history, and per-course accuracy, module scores and strongest and weakest concepts." },
    async () => text(await learnerStats(env, owner)),
  );

  server.registerTool(
    "get_course",
    {
      description: "Read a course: modules, the current question, concept mastery and the agent's log. Answer keys stay hidden until a question is answered.",
      inputSchema: { course_id: z.string() },
    },
    async ({ course_id }) => {
      const view = await courseView(env, course_id, owner);
      return view ? text(view) : failure("Course not found.");
    },
  );

  server.registerTool(
    "answer_question",
    {
      description: "Submit an answer. For mcq, send the 0-based option index as a string. For short, send the text. Returns the verdict and feedback.",
      inputSchema: { question_id: z.string(), response: z.string().max(4000) },
    },
    async ({ question_id, response }) => {
      try {
        return text(await answerQuestion(env, question_id, response, owner));
      } catch (error) {
        if (error instanceof AnswerError) return failure(error.message);
        throw error;
      }
    },
  );

  server.registerTool(
    "advance_course",
    {
      description: "Have the agent read the learner's state and act: write the next questions, add follow-ups or move on. Call when get_course shows needs_agent.",
      inputSchema: { course_id: z.string() },
    },
    async ({ course_id }) => {
      const result = await advance(env, course_id, owner);
      if (result.status === "missing") return failure("Course not found.");
      if (result.status === "error") return failure(result.error ?? "The agent failed.");
      return text({ result: result.status, course: await courseView(env, course_id, owner) });
    },
  );

  server.registerTool(
    "get_daily_recall",
    {
      description:
        "Start or resume the learner's daily recall: today's short set of questions on ideas from modules they have passed. Returns the current question, progress through the set, the streak, " +
        `the course to continue and what to take up next. draws_from says which curriculum the set comes from, or all courses. ${RECALL_RULES} Send their reply with answer_recall_question. ` +
        "status is ready (ask the question), done, empty (nothing to recall yet) or skipped (they skipped today, so don't ask).",
    },
    async () => attempt(async () => {
      const view = await today(env, owner);
      return {
        day: view.day,
        ...stateForModel(view),
        continue: view.continue && { course_id: view.continue.course.id, title: view.continue.course.title ?? view.continue.course.prompt, detail: view.continue.detail, questions_waiting: view.continue.waiting },
        up_next: view.up_next && { library_id: view.up_next.course.id, title: view.up_next.course.title, summary: view.up_next.course.summary, detail: view.up_next.detail },
        unfinished_session: unfinishedForModel(view.unfinished),
        starter_courses: view.picks.map(({ id, title, summary, level }) => ({ library_id: id, title, summary, level })),
      };
    }),
  );

  server.registerTool(
    "answer_recall_question",
    {
      description:
        "Submit the learner's own answer to a recall question, only after they have given it in their latest message. Answers are final and change when the idea comes back, so never guess or fill one in, and ask again if it isn't clear which option they mean. " +
        "Returns the verdict, feedback, the right answer, when they'll see the idea again, and the next question. Tell them how they did before asking the next question, then wait again. " +
        "When recall.status is done, sum up the result and the streak instead. Not for course questions from get_course, which use answer_question.",
      inputSchema: {
        question_id: z.string().describe("question_id from the recall question"),
        response: z.string().max(4000).describe("For mcq, the letter of the option they picked, such as B. For short, their answer in their own words, unedited."),
      },
    },
    async ({ question_id, response }) => attempt(async () => {
      const { options, shown, answered } = await recallChoices(env, owner, question_id);
      const index = options && (choiceIndex(shown!, response) ?? choiceIndex(options, response));
      if (options && index === null) throw new AnswerError(`Send the letter of the option the learner picked, A to ${letter(options.length - 1)}.`, 400);
      const { result, schedule, ...state } = await answerRecall(env, owner, question_id, options ? String(index) : response);
      return {
        result: {
          question_id, verdict: result.verdict, feedback: result.feedback, response: result.response,
          correct_option: options && result.correct_index !== null ? lettered(shown!)[result.correct_index] : null,
          reference: result.reference, source_url: result.source_url,
          // The first answer stands, so a second one is not graded, even when the two arrive together.
          already_answered: answered || (options ? result.chosen_index !== index : result.response !== response.trim()),
        },
        comes_back: schedule,
        ...stateForModel(state),
      };
    }),
  );

  server.registerTool(
    "skip_recall_question",
    {
      description: "Skip one recall question when the learner asks to. It isn't graded, can't be answered afterwards, and its idea comes back another day. Returns the next question.",
      inputSchema: { question_id: z.string().describe("question_id from the recall question") },
    },
    async ({ question_id }) => attempt(async () => stateForModel(await skipRecall(env, owner, question_id))),
  );

  server.registerTool(
    "skip_recall_day",
    {
      description: "Skip daily recall for today when the learner asks to, or undo that with skipped: false, which brings back today's set where they left it.",
      inputSchema: { skipped: z.boolean().default(true).describe("true to skip today, false to undo the skip") },
    },
    async ({ skipped }) => attempt(async () => stateForModel(await skipRecallDay(env, owner, skipped))),
  );

  server.registerTool(
    "more_recall_questions",
    {
      description: "Add up to 5 more questions once a recall set is done, if more_available is true and the learner wants to keep going. Returns the next question.",
      inputSchema: { session_id: z.string().min(1).optional().describe("session_id of a start_recall_session session, to add to that one. Leave out to add to today's set.") },
    },
    async ({ session_id }) => attempt(async () => stateForModel(await moreRecall(env, owner, undefined, undefined, session_id ?? null))),
  );

  server.registerTool(
    "start_recall_session",
    {
      description:
        "Recall outside today's set. Send exactly one of: course_id for one course, curriculum_id for a saved curriculum, course_ids for several courses without saving them, or session_id to carry on with an unfinished session from today. " +
        "Starting the same one again carries on with it. Starting one on courses that overlap another unfinished session takes those courses' open questions out of the other, so if the learner has an unfinished session, ask whether to carry on with it first. Draws only on passed modules, and its answers count toward the day and the streak. " +
        `Returns the first question; answer and skip with the same tools as daily recall. ${RECALL_RULES}`,
      inputSchema: {
        course_id: z.string().min(1).optional().describe("The learner's course id, from list_courses"),
        curriculum_id: z.string().min(1).optional().describe("From list_curricula"),
        course_ids: z.array(z.string()).min(1).max(99).optional().describe("The learner's course ids, to recall together this once"),
        session_id: z.string().min(1).optional().describe("unfinished_session.session_id from get_daily_recall or list_curricula"),
      },
    },
    async ({ course_id, curriculum_id, course_ids, session_id }) => attempt(async () => {
      if ([course_id, curriculum_id, course_ids, session_id].filter((v) => v !== undefined).length !== 1) throw new AnswerError("Send exactly one of course_id, curriculum_id, course_ids or session_id.", 400);
      if (course_id !== undefined) return stateForModel(await startCourseRecall(env, owner, course_id));
      return stateForModel(await startCurriculumRecall(env, owner, { curriculum_id, course_ids, session: session_id }));
    }),
  );

  server.registerTool(
    "list_curricula",
    {
      description:
        "The learner's curricula: sets of their own courses to recall together. Shows what daily recall draws from (one curriculum, or all courses), whether each has ideas to recall and if not why (start_recall_session can still refuse when today's set already holds them all), any unfinished session, " +
        "and all their courses under their topics, to pick from.",
    },
    async () => attempt(async () => curriculaForModel(await curriculaView(env, owner))),
  );

  server.registerTool(
    "save_curriculum",
    {
      description:
        "Save a new curriculum from courses the learner picked, or change one by sending its curriculum_id. When changing one, anything left out stays as it is, and course_ids replaces the whole list. " +
        "Confirm the courses with the learner first unless they named them. Returns the saved curriculum_id and the list as list_curricula does.",
      inputSchema: {
        curriculum_id: z.string().min(1).optional().describe("The curriculum to change. Leave out to make a new one."),
        name: z.string().max(60).optional().describe("Optional. Without a name it is shown by its courses. An empty name removes it."),
        course_ids: z.array(z.string()).min(1).max(99).optional().describe("The learner's course ids, from list_curricula or list_courses. Needed for a new one."),
        use_for_daily_recall: z.boolean().optional().describe("true to make daily recall draw from it, false to go back to all courses if it does now. Only when the learner asks."),
      },
    },
    async ({ curriculum_id, name, course_ids, use_for_daily_recall }) => attempt(async () => {
      if (curriculum_id === undefined && course_ids === undefined) throw new AnswerError("Send course_ids: a new curriculum needs at least one course.", 400);
      const { id, ...view } = await saveCurriculum(env, owner, curriculum_id ?? null, { name, course_ids, daily: use_for_daily_recall });
      return { saved_curriculum_id: id, ...curriculaForModel(view) };
    }),
  );

  server.registerTool(
    "delete_curriculum",
    {
      description:
        "Delete a curriculum, only when the learner asks to. Its courses, answers and schedule stay. If daily recall draws from it, daily recall goes back to all courses. Returns the list that is left.",
      inputSchema: { curriculum_id: z.string().describe("From list_curricula") },
    },
    async ({ curriculum_id }) => attempt(async () => curriculaForModel(await removeCurriculum(env, owner, curriculum_id))),
  );

  server.registerTool(
    "get_recall_settings",
    { description: "The learner's recall settings: the daily goal, whether short written answers are asked, the time zone their day follows (set by the web app or phone), what daily recall draws from (a curriculum or all courses), and which courses count as all courses." },
    async () => attempt(async () => settingsForModel(await recallSettings(env, owner))),
  );

  server.registerTool(
    "update_recall_settings",
    {
      description:
        "Change the recall settings the learner asked to change; anything left out stays as it is. A new daily goal or short-answer choice applies from the next set. " +
        "Daily recall draws from one source: a curriculum, or all the learner's courses except those turned off in courses. Changing the source replaces today's unanswered questions at once and keeps the answers. " +
        "While a curriculum is the source, turning courses on or off has no effect until it is all courses again. Returns the settings after the change.",
      inputSchema: {
        daily_goal: z.literal(GOALS).optional().describe("Questions in a day's set"),
        short_answers: z.boolean().optional().describe("Whether to ask questions answered in writing as well as multiple choice"),
        courses: z.array(z.object({ course_id: z.string(), included: z.boolean() })).max(99).optional().describe("Courses to turn on or off when daily recall draws from all courses. Courses not listed stay as they are."),
        draw_from: z.string().optional().describe('What daily recall draws from: a curriculum_id from list_curricula, or "all" for all courses'),
      },
    },
    async ({ daily_goal, short_answers, courses, draw_from }) => attempt(async () => settingsForModel(await changeRecallSettings(env, owner, {
      daily_goal, short_answers, recall_courses: courses && Object.fromEntries(courses.map((c) => [c.course_id, c.included])),
      recall_source: draw_from === "all" ? null : draw_from,
    }))),
  );

  server.registerTool(
    "get_streak",
    {
      description:
        "The learner's streak: the current and longest run, rest days saved, answers still needed today, this week from Monday, and a 28-day calendar ending today. " +
        "Each day is done, rest (covered by a saved rest day), missed, today, future or none (before they started), with its recall and course answers.",
    },
    async () => attempt(() => streak(env, owner)),
  );

  return server;
}
