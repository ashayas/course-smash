# Course Smash

![Course Smash flow](docs/course-smash.gif)

Say what you want to learn. An agent builds a course of multiple-choice and short-answer questions, multiple-choice answers are checked against the answer key, a decision model rates short answers against your goal, and the agent reads your results to write what comes next.

The same app runs on Cloudflare or in Docker.

The design is an isometric city: every course is a building, one floor per module, and floors light up as you pass them. See [DESIGN.md](DESIGN.md).

## How it works

![Sketch: the user asks the agent for a course and answers questions into state. The agent builds courses, reads the state and changes the questions.](docs/architecture-sketch.png)

1. You describe what you want to learn, and the agent plans modules and writes the first questions.
2. You answer. Multiple-choice answers are checked against the answer key with no model involved. Short answers are rated by the decision model against your goal, and a writing model explains the result.
3. Your answers go into the learner state. When a round ends, the decision model reads that state and either adds follow-up questions on weak concepts or moves you on.

### How well you need to know a module

When a course starts, the decision model rates each module against your goal as core, supporting or background. That sets the module's bar and how many follow-up rounds it can get:

| Importance | Bar per subtopic | Follow-up rounds |
|---|---|---|
| Core | 80% | up to 3 |
| Supporting | 70% | up to 2 |
| Background | 55% | 1 |

After each round, a module with every subtopic at or above its bar passes straight away. Otherwise the decision model sees the bar, the subtopics below it and any not yet asked, and decides whether the gaps matter for your goal. Mastery is per subtopic, and recent answers count most.

### The library

Besides courses written on demand, there's a library of ready-made short courses on AI engineering, Kubernetes, inference engineering, identity and integrations (OAuth, OIDC, SCIM, connectors), cybersecurity, robotics and hardware for beginners, and AI policy. Each module comes with a bank of 16 to 30 reviewed questions. Starting a library course asks what you want out of it, so the bars fit you.

### Bank first, write when needed

Every course has a question bank. Library courses share theirs; a course you plan yourself gets a private one. Each round decides where its questions come from:

| Round | Source |
|---|---|
| First round | The bank's reviewed core set. |
| Follow-up, with enough unused bank questions on your weak subtopics | Clef compares your wrong answers with the bank questions on offer. If they'd expose and fix the confusion, they're used; if your answers show a misconception they don't touch, new ones are written. |
| Follow-up, after a round of bank follow-ups that still left you below the bar | New questions aimed at your answers, since more of the same isn't working. |
| Follow-up, with too few bank questions left | New questions. |

Every question the agent writes is saved to the bank as `generated`. Reviewed questions are always drawn before generated ones. Multiple choice is graded by the answer key stored with the question, never by a model, and a question can carry a `source_url` that's shown after you answer.

Questions can include diagrams and formulas. Diagrams are SVG, cleaned against an allowlist on the server and shown through `<img>`, where SVG can't run scripts. A model can draw one, or describe an array, a tree or a table as data for the server to draw (`src/schematic.ts`); a verdict can come with growth curves or a recursion tree built the same way. Formulas are LaTeX between `\(` and `\)`, or `\[` and `\]` for one on its own line, typeset by a local copy of KaTeX with its own fonts. Models often write math as plain text instead (`O(n^2)`, `v₁`), or as LaTeX without the delimiters, so `src/math.ts` rewrites it into that form when a question is saved and when it is served. Dollar signs stay literal, because prices come up a lot.

### Topics, learning paths and similar courses

Every library course and bank question is embedded with Workers AI (`@cf/baai/bge-base-en-v1.5`) in the background (`src/embeddings.ts`):

- Adding to a bank (a new course, a saved question, a library import) queues it on `coursesmash-embed`. A cron sweep every 10 minutes catches anything missed. Only text that changed is re-embedded.
- Vectors live in D1 (`course_embeddings`, `question_embeddings`) and in the Vectorize index `coursesmash-embeddings`, which answers nearest-neighbour queries across the library.
- When the library changes size, the courses are clustered into topics (k-means, about 8 courses per topic) and a model names each topic and works out which courses build on which (`course_prerequisites`). The library can be browsed by topic, with each topic's courses in study order.
- A library course page shows what to take first, what it leads to, similar courses, and the subtopics learners miss most.
- Follow-up rounds pick the unused bank questions closest in meaning to the ones you missed. When new questions are written, the closest reviewed questions from elsewhere in the library are given to the writer as examples of angles to take.

APIs: `GET /api/topics`, `GET /api/catalog` (each course has `topic` and `requires`, each topic a `course_ids` path), `GET /api/catalog/:id` (`prerequisites`, `leads_to`), `GET /api/catalog/:id/similar` and `GET /api/catalog/:id/misses`. On Node or Docker there's no Vectorize or queue: similarity scans D1 and embedding runs in-process.

The library is generated with Claude by `scripts/catalog/generate.mjs` and loaded with `scripts/catalog/import.mjs`. See [Build the library](#build-the-library).

### Daily recall and the streak

The app opens on Today: about 10 questions from what you've already learned, your streak, and the course to carry on with.

- **What comes back.** Each subtopic of a module you've passed is a recall item with its own schedule (`src/fsrs.ts`, FSRS-5 with its default weights). A miss comes back in a day or two, a right answer in about 3 days, then about 10 days, a month and 3 months. Nothing waits longer than 180 days.
- **The day's set** (`src/recall.ts`) is the most overdue items, at most 4 from one course, plus up to 3 unanswered questions from courses in progress, then items that aren't due yet. "5 more questions" adds to it by the same rules.
- **What it draws from** (`src/curricula.ts`). One source at a time: all your courses, less any you've taken out, or one curriculum, a set of courses you pick and can name. Choosing a source sets aside today's unanswered questions from other courses and fills the set up again, and changing back brings them back. You can also recall a curriculum, or any courses you tick, as a session on its own, which asks only about modules you've passed.
- **The question** for an item is a bank question on that subtopic you haven't had, reviewed ones first, and the one closest in meaning to what you missed. When the bank runs out, the question you answered longest ago comes back. No model writes recall questions.
- **Grading** is by the answer key for multiple choice, with no model. Short answers are graded as in a course.
- **The streak** (`src/days.ts`) counts days with 5 answers, recall or course. A day is your own calendar day, turning over at 3:00 am, in the time zone your device sends in `X-Time-Zone`. Every 7 days in a row bank a rest day, up to 2, and a missed day spends one.
- **Continue and Up next.** Today offers the course you answered in last. On its last module, it also suggests the library course it leads to. The cron writes the next round for any course whose round is fully answered, so the question is there when you come back.

APIs: `GET /api/today`, `POST /api/recall/:id/answer`, `POST /api/recall/:id/skip`, `POST /api/recall/more`, `POST /api/recall/skip-day`, `POST /api/recall/session` (`curriculum_id` or `course_ids`), `GET` and `POST /api/curricula`, `PUT` and `DELETE /api/curricula/:id`, and `GET` and `PUT /api/settings` (`recall_source` is a curriculum's id, or null). `GET /api/stats` carries the same `streak` object.

## Screenshots

| | |
|---|---|
| ![Log in](docs/screenshots/01-login.png) | ![Describe what you want to learn](docs/screenshots/02-describe.png) |
| Log in | Describe what you want to learn |
| ![The agent plans the course](docs/screenshots/03-building.png) | ![A multiple-choice question](docs/screenshots/04-question.png) |
| The agent plans the course | Answer a multiple-choice question |
| ![Multiple-choice result](docs/screenshots/05-multiple-choice-result.png) | ![A short-answer question](docs/screenshots/06-short-answer.png) |
| Checked against the answer key | Write a short answer |
| ![Short-answer result](docs/screenshots/07-short-answer-result.png) | ![The agent reads your answers](docs/screenshots/08-agent-reading.png) |
| Rated by the decision model | The agent reads your answers |
| ![Follow-up questions](docs/screenshots/09-follow-up.png) | ![Course finished](docs/screenshots/10-finished.png) |
| Follow-ups aimed at your weak spots | Finish the course |
| ![Today](docs/screenshots/11-today.png) | ![A recall answer](docs/screenshots/12-recall-result.png) |
| Today: the day's recall, your streak and what's next | A recall answer |
| ![Recall done](docs/screenshots/13-recall-done.png) | ![Today after recall](docs/screenshots/14-today-after-recall.png) |
| Recall done, and when each idea comes back | Today after recall: continue, and what to take next |
| ![Curricula](docs/screenshots/16-curricula.png) | ![Recalling a curriculum](docs/screenshots/17-today-curriculum.png) |
| Curricula: pick courses from the tree, save them, and choose what daily recall draws from | Today, drawing from a curriculum |

| | Cloudflare | Docker |
|---|---|---|
| Runtime | Workers | Node 22 (`src/server/node.ts`) |
| Database | D1 | SQLite file in a volume |
| Static files | Assets | Served from `public/` |
| Login rate limit | Rate Limiting binding | In memory |
| Decision model | Clef | Clef, or any OpenAI-compatible model |
| Writing model | gpt-oss on Workers AI | gpt-oss on Workers AI, or any OpenAI-compatible model |

## Run with Docker

```sh
cp .env.example .env   # set USER_NAME, PW and one inference option
docker compose up --build
```

Open http://localhost:8787. Set `PORT` in `.env` to use a different host port. Answers live in the `coursesmash-data` volume and migrations run at startup.

If you serve it over HTTPS, put it behind a reverse proxy that sets `X-Forwarded-Proto: https`, so the session cookie is marked `Secure`. Behind a proxy, every visitor shares one IP for the login rate limit.

Without Docker, on Node 22:

```sh
npm ci && npm run build:server
set -a; source .env; set +a; npm run start:server
```

## Develop on Cloudflare's runtime

```sh
npm ci
cp .env.example .dev.vars   # fill it in; delete the OpenAI lines unless you use them
npm run db:migrate:local
npm run dev
```

## Deploy to Cloudflare

1. In `wrangler.jsonc`, set `account_id`, `vars.CLOUDFLARE_ACCOUNT_ID`, the `routes` domain and the D1 `database_id` to your own. Create the database with `npx wrangler d1 create coursesmash-db`.
2. Set the secrets: `npx wrangler secret put USER_NAME`, then the same for `PW` and `CLOUDFLARE_API_KEY`.
3. Create the embedding resources:
   ```sh
   npx wrangler vectorize create coursesmash-embeddings --dimensions=768 --metric=cosine
   for p in kind visibility course; do npx wrangler vectorize create-metadata-index coursesmash-embeddings --property-name=$p --type=string; done
   npx wrangler queues create coursesmash-embed
   ```
4. Run `npm run deploy`, which applies D1 migrations and then deploys.

### Deploy on git push (Workers Builds)

Connect the repo in the dashboard: Workers & Pages → `coursesmash` → Settings → Builds → Connect, then pick the GitHub repo. Use these settings:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Build command | `npm ci` |
| Deploy command | `npm run deploy` (applies D1 migrations, then deploys) |
| Non-production branch deploy command | `npx wrangler versions upload` (a preview URL per branch, with no migrations) |
| Build watch paths | Include `*`, exclude `ios/*` and `android/*`, so app-only changes don't redeploy the Worker |

The build's API token needs D1 edit access, since the deploy command runs migrations. After that, merging to `main` deploys, and every other branch gets a preview version.

## Accounts

The admin login comes from the `USER_NAME` and `PW` secrets. Add more people with `scripts/add-user.mjs`, which stores a PBKDF2 hash of the password, never the password itself. Each account sees only its own courses, on the web and over MCP.

```sh
# Cloudflare
NEW_PASSWORD='their-password' node scripts/add-user.mjs <username> > user.sql
npx wrangler d1 execute coursesmash-db --remote --file user.sql && rm user.sql

# Docker
docker compose exec -e NEW_PASSWORD='their-password' coursesmash node scripts/add-user.mjs <username> --sqlite /data/coursesmash.db
```

Run the same command again to change a password. That also signs the person out everywhere.

## MCP

`/mcp` serves MCP over Streamable HTTP, with `Authorization: Basic base64(username:password)` for any account.

| Tools | What they do |
|---|---|
| `create_course`, `list_library`, `similar_library_courses`, `start_library_course` | Build a course, or find and start one from the library |
| `list_courses`, `get_course`, `answer_question`, `advance_course` | Take a course |
| `get_daily_recall`, `answer_recall_question`, `skip_recall_question`, `skip_recall_day`, `more_recall_questions` | Do the day's recall set, one question at a time |
| `start_recall_session` | Recall one course, a curriculum or a few picked courses, or carry on with an unfinished session |
| `list_curricula`, `save_curriculum`, `delete_curriculum` | Sets of courses to recall together, and every course under its topic to pick from |
| `get_recall_settings`, `update_recall_settings` | Daily goal, short answers, and what daily recall draws from |
| `get_stats`, `get_streak` | Accuracy and activity, the streak and its 28-day calendar |

Ask your client for "my daily recall" to start. Multiple-choice recall answers are sent as letters. MCP clients don't send a time zone, so the day follows the one the web app or a phone last stored for the account.

## iOS and Android apps

There are two native apps: an iPhone app in [`ios/`](ios/README.md) (SwiftUI) and an Android app in [`android/`](android/README.md) (Kotlin and Jetpack Compose). Each is a port of the web app that uses the same `/api/` endpoints, and each draws the city by running `public/city.js`, so all three show the same buildings. They log in with `POST /api/login`, which returns a session token for `Authorization: Bearer`.

```sh
brew install xcodegen
cd ios && xcodegen && open CourseSmash.xcodeproj     # iOS

cd android && ./gradlew :app:installDebug            # Android, onto a running emulator or device
```

Signing, store listings and how to submit are in each folder's README. The Worker build never includes either folder, and `npm run check:isolation` checks it.

## Build the library

The topics live in `scripts/catalog/topics.json`. The generator sends Message Batches to Claude Opus 5.5, at half the normal price: an outline per course, a question bank per module, then a review of every bank that fixes or drops questions with a wrong key. Two more stages grow live modules: each expansion adds 8 follow-up questions that don't repeat the existing ones, and only those 8 are reviewed before they join the bank. Results go to `catalog/courses/`, and a rerun only does what's missing.

```sh
set -a; source .env; set +a      # needs ANTHROPIC_API_KEY
node --experimental-strip-types scripts/catalog/generate.mjs run --cap 150
node --experimental-strip-types scripts/catalog/generate.mjs status
node scripts/catalog/import.mjs --remote   # or --local, or --sqlite <path> for Docker
```

Courses can also be written by hand (or by agents) from primary sources. Put a `plan.json` and one `modules/m<position>.json` per module in a folder, check each module with `node scripts/catalog/check-draft.mjs <module.json>`, then run `node scripts/catalog/merge-drafts.mjs <folder> <track>` to write the course file and import it as usual. `scripts/catalog/briefs/canada-ai-policy.md` is the brief used for the AI policy course.

Every response's token usage is logged to `catalog/.state/ledger.jsonl`. Before a batch is sent, its worst case (every request using all of its `max_tokens`) is added to the spend so far, and requests are dropped until that fits under `--cap`. Only modules that passed review are imported.

## Check your work

```sh
npm run typecheck
npm test
node --experimental-strip-types evals/run_evals.mjs
```

`npm test` runs the scheduler, streak and recall tests on an in-memory SQLite, with the real migrations and no model calls.

To try the app with a learner who has something on every screen (a streak, questions to recall, a course to continue), make the demo data and start the Node server on it:

```sh
node scripts/demo.mjs data/demo.db
npm run build:server
set -a; source .env; set +a
DATABASE_PATH=data/demo.db CLOUDFLARE_ACCOUNT_ID=<your account id> npm run start:server
```

The app walkthroughs can run against it: set `CS_BASE_URL` to `http://localhost:8787` for iOS or `http://10.0.2.2:8787` for Android.

`node scripts/demo.mjs data/demo.db --keep-library` starts the learner over and keeps the library with its embeddings, topics and learning paths, which the server takes about twenty minutes to make for a full library. `node scripts/demo-keys.mjs data/demo.db` is a local helper that tells a walkthrough the right answer to the demo learner's current question, so a demo run can score well. Set `CS_KEY_URL` to `http://localhost:8790` or `http://10.0.2.2:8790` to use it.

## Marketing images and the press kit

`node scripts/marketing/build.mjs --ios ios/build/walkthrough --android android/build/walkthrough` makes every marketing picture from walkthrough captures and `public/city.js`: the store screenshots for both apps (a real screen under a headline), the Google Play feature graphic, and the press kit in `public/press-kit`, which the page at [/press](https://coursesmash.app/press) offers for download. `node scripts/og.mjs` draws the link preview, `public/og.png`. Both need Google Chrome.

## Evals

`evals/` holds 140 synthetic cases: 40 on course quality, 50 on question quality and 50 on grading decisions. The harness validates them and scores local heuristic graders, with no API calls. Its baseline numbers describe those heuristics, not Clef or any other model. See [evals/README.md](evals/README.md).

> [!CAUTION]
> This eval set is educational. It was generated with frontier-model subagents for a live demo. Don't use frontier models to create eval sets for your own work unless you've checked the provider's usage policy first.

### Development

Built during a 15-minute demo at the BIOS SPHERE conference, starting from a hand-drawn sketch (above) and this prompt:

```text
I'd like to build a course agent where a user can use a prompt to generate a multiple-choice questionnaire-based module course on a topic. There should be a database where we have some state that the course answers go to. The agent should then create some questions based on the feedback. The questions should be multiple-choice and also short answer.

Let's have a GPT-based decision model actually evaluate the course outputs, and let's use my common infrastructure substrate to deploy this. Let's use Ayush's. Ayush, I'm going to use your Hex UI that you just built. I'm going to use hex.ig/bio-world, I think, as the design system, and let's deploy it
```

The eval set came from this prompt:

```text
Spin up five subagents to create evals for this task. Use synthetic data. Use your own harness and
do not use any external API calls. Create data for both whether or not something is a good question
and whether or not something is a good course, and also for grading of the question that will be
done by the decision model. I want you to create an eval set.
```
