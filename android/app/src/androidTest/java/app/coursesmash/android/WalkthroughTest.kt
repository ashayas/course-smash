package app.coursesmash.android

import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlin.math.abs

/**
 * Walks every flow of the app against a real Worker and saves a screenshot of each screen.
 *
 * Settings are instrumentation arguments (`-e name value`), passed by android/scripts/walkthrough.sh:
 *   csUser, csPw        the login to use (never commit these)
 *   csBaseUrl           optional, a Worker other than the one the app is built for
 *   csLibraryCourse     optional, the library course to start (default "Kubernetes architecture")
 *   csQuick             optional, set to 1 to stop after login, Today and the city
 *   csKeyUrl            optional, the answer-key helper for a local demo database (scripts/demo-keys.mjs). With it the
 *                       test answers correctly, apart from one recall question and one course question that it gets
 *                       wrong on purpose. Without it, or when the helper has no answer, it answers as it always has.
 *   csMathGallery       optional, set to 1 to only log in, open the course "Algorithms and math" (the demo data made with
 *                       `scripts/demo.mjs --math`) and take a picture of each of its questions and verdicts, as
 *                       math-NN-stem and math-NN-verdict. The first answer is wrong on purpose.
 * Pictures named store-... are the ones the store screenshots are made from, each with its subject at the top.
 * When the learner has a course titled "Algorithms and math", the test answers its first question, for a picture of
 * formulas in a question and in a verdict. Without that course the step is skipped.
 * The test answers today's recall questions when the learner has any, and passes without them (`recall.status` of `empty`).
 * It starts one library course and one planned course, and deletes both before it ends. It changes the daily goal, the
 * short answers setting and what daily recall draws from, and puts all three back. It makes a curriculum, uses it for
 * daily recall, recalls it, edits it and deletes it. The Worker must have curricula for that part; without them it is skipped. It recalls the
 * Kubernetes architecture course on its own when the learner has it, as the demo learner does.
 * Screenshots go to the app's files/walkthrough folder.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class WalkthroughTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private companion object {
        /** With the answer key, the one answer in recall and the one in the course that are wrong on purpose. */
        const val WRONG_TURN = 2

        /** The demo course whose questions are full of formulas. */
        const val MATH_COURSE = "Algorithms and math"
    }

    private val arguments = InstrumentationRegistry.getArguments()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val shots = File(instrumentation.targetContext.filesDir, "walkthrough")
    private var counter = 0

    @Test
    fun walkthrough() {
        try {
            walk()
        } catch (failure: Throwable) {
            // Keep a picture of where it stopped.
            runCatching { shot("failure") }
            throw failure
        }
    }

    private fun walk() {
        val user = arguments.getString("csUser")
        val password = arguments.getString("csPw")
        assumeTrue("Pass csUser and csPw to run the walkthrough.", user != null && password != null)
        shots.deleteRecursively()
        shots.mkdirs()

        val intent = Intent(instrumentation.targetContext, MainActivity::class.java)
            .putExtra("cs_still", true) // looping art would keep the app from ever going idle
        arguments.getString("csBaseUrl")?.let { intent.putExtra("cs_base_url", it) }
        val app = ActivityScenario.launch<MainActivity>(intent)

        // Start signed out, whatever an earlier run left behind.
        if (waitForAny(listOf("log-in", "tab-you"), 30) == "tab-you") {
            press("tab-you")
            tap("log-out")
        }

        waitFor("log-in", 15)
        if (arguments.getString("csMathGallery") != null) {
            rule.onNodeWithTag("username").performTextInput(user!!)
            rule.onNodeWithTag("password").performTextInput(password!!)
            rule.onNodeWithTag("password").performImeAction()
            mathGallery()
            return
        }

        // Login: a wrong password is refused, the right one gets in.
        shot("login")
        rule.onNodeWithTag("username").performTextInput(user!!)
        rule.onNodeWithTag("password").performTextInput("not-the-password")
        rule.onNodeWithTag("password").performImeAction()
        rule.waitUntilAtLeastOneExists(hasText("That username or password isn't right."), 20_000)
        Espresso.closeSoftKeyboard()
        shot("login-wrong-password")
        rule.onNodeWithTag("password").performTextReplacement(password!!)
        rule.onNodeWithTag("password").performImeAction()

        // The app opens on Today.
        today()

        // City: the composer, the city and the learner's courses.
        press("tab-city")
        waitFor("build-course", 30)
        rule.waitUntilAtLeastOneExists(hasText("TCP well enough to debug slow APIs"), 20_000)
        Thread.sleep(2000)
        Espresso.closeSoftKeyboard()
        shot("city")
        rule.onNodeWithText("TCP well enough to debug slow APIs").performClick()
        assertEquals("I want to learn TCP well enough to debug slow APIs.", text("prompt"))
        Espresso.closeSoftKeyboard()
        rule.onNodeWithTag("prompt").performTextReplacement("")

        // The city is a map: the front lot is the newest course, or the building site when there are none.
        scrollTo("city")
        Thread.sleep(1500)
        shot("city-map")
        toTop("city")
        Thread.sleep(1200)
        storeShot("store-city")
        rule.onNodeWithTag("city").performTouchInput { click(Offset(width * 0.5f, height * 0.74f)) }
        // A course opens on its question, try-again or finished panel. The page scrolls there, so the title may be off screen.
        if (runCatching { waitForAny(listOf("check-answer", "try-again", "finished"), 12) }.isSuccess) {
            Thread.sleep(1000)
            shot("city-building-opens-course")
            if (exists("figure")) { scrollTo("figure"); Thread.sleep(1500); shot("question-diagram") }
            press("tab-city")
        }
        Espresso.closeSoftKeyboard()
        waitFor("build-course", 20)
        if (arguments.getString("csQuick") != null) return

        scrollToFirst("course-card")
        shot("city-courses")
        math()

        // Recall one course on its own, from its page.
        courseRecall()

        // A finished course, when the learner has one: the lit building under confetti.
        val finished = hasTestTag("course-card") and hasText("Finished", substring = true)
        if (runCatching { rule.onNode(hasScrollToNodeAction()).performScrollToNode(finished) }.isSuccess) {
            rule.onNode(finished).performClick()
            waitFor("finished", 30)
            Thread.sleep(1500)
            shot("finished-course")
            press("back")
        }

        // Library: browse, filter by track, search.
        press("tab-library")
        waitFor("library-search", 30)
        waitFor("library-count", 20) // by topic, the first card can be below the fold
        Thread.sleep(1500)
        shot("library")

        // By topic: each topic is a learning path, with its courses in study order.
        if (exists("group-topic")) {
            if (runCatching { scrollTo("topic-path") }.isSuccess) {
                Thread.sleep(1200)
                shot("library-topics")
                // The store picture is the first topic as its own learning path: its name, what it covers, then its courses in study order.
                toTop("topic-head", margin = 12)
                Thread.sleep(1200)
                storeShot("store-library-path")
                rule.onAllNodesWithTag("topic-path").onFirst().performClick()
                scrollTo("library-count")
                settle("library-count")
                shot("library-path")
            } else {
                // No topic has a path of its own, so the picture is the library by topic.
                storeShot("store-library-path")
            }
            tap("group-track")
            scrollTo("library-count")
            settle("library-count")
        }
        val total = text("library-count")
        rule.onNodeWithText("Cybersecurity").performClick()
        rule.waitUntil(20_000) { text("library-count") != total }
        settle("library-count")
        shot("library-track")
        rule.onNodeWithText("All tracks").performClick()
        rule.waitUntil(20_000) { text("library-count") == total }
        rule.onNodeWithTag("library-search").performTextInput(arguments.getString("csLibraryCourse") ?: "Kubernetes architecture")
        rule.waitUntil(20_000) { text("library-count") != total }
        Espresso.closeSoftKeyboard()
        settle("library-count")
        shot("library-search")

        // A library course: what it covers, then start it. A course the learner already has offers Continue and
        // Recall instead of Start, so the test takes a picture of that and starts the next course in the results.
        val tried = mutableListOf<String>()
        while (true) {
            // The next card in the results that hasn't been opened yet. Cards below the fold exist once the page scrolls to them.
            val next = tried.fold(hasTestTag("library-card")) { matcher, title -> matcher and !hasText(title) }
            scrollTo("library-card", next)
            val card = rule.onAllNodes(next).onFirst()
            val title = card.fetchSemanticsNode().config.getOrNull(SemanticsProperties.Text)?.getOrNull(1)?.text.orEmpty()
            assertTrue("A library card shows its title", title.isNotEmpty())
            tried += title
            card.performClick()
            if (waitForAny(listOf("start-course", "library-yours"), 30) == "start-course") break
            Thread.sleep(1500)
            shot("library-course-yours")
            assertTrue("A course of yours offers Continue", exists("library-continue"))
            assertTrue("A course of yours offers Recall", exists("course-recall"))
            press("back")
            waitFor("library-count", 20)
        }
        shot("library-course")
        // The learning path around the course, similar courses and where learners slip, when the course has them.
        for ((tag, name) in listOf("slips" to "where-learners-slip", "path-prerequisites" to "take-these-first", "path-leads-to" to "leads-to", "similar-courses" to "similar-courses")) {
            if (runCatching { scrollTo(tag) }.isSuccess) {
                Thread.sleep(1200)
                shot("library-course-$name")
            }
        }
        tap("start-course")

        // The course: the agent opens it and the first question arrives.
        waitFor("check-answer", 240)
        Thread.sleep(1000)
        shot("question")
        if (exists("option-0")) storeShot("store-question")
        // The course's own title when it is on screen. The search may have put another course first, so the words
        // searched for won't do; without a title the answer-key helper takes the learner's newest course, which is this one.
        val courseTitle = if (exists("course-title")) text("course-title") else ""

        // Answer until a short answer comes up, or five questions in.
        var sawChoice = false
        var sawShort = false
        var asked = 0
        var sawStoreQuestion = false
        while (asked < 5 && !(sawChoice && sawShort)) {
            // A new question is on screen once its "Check my answer" button is.
            waitFor("check-answer", 240)
            asked += 1
            if (asked > 1) { Thread.sleep(800); shot("question-$asked") }
            if (exists("figure")) { scrollTo("figure"); Thread.sleep(1500); shot("question-diagram") }
            // With the answer key every answer is right, apart from the second, which is wrong on purpose.
            val known = key("/course?title=" + URLEncoder.encode(courseTitle, "UTF-8"))
            val miss = asked == WRONG_TURN
            if (exists("option-1")) {
                if (!sawStoreQuestion && asked > 1) { sawStoreQuestion = true; if (!storeExists("store-question")) storeShot("store-question") }
                tap("option-${option(known, "option", wrong = miss) ?: 1}")
                if (!sawChoice) shot("option-selected")
                tap("check-answer")
                waitFor("verdict", 60)
                Thread.sleep(1200)
                if (!sawChoice) shot("verdict-multiple-choice") else if (known != null && miss) shot("verdict-wrong")
                sawChoice = true
            } else {
                scrollTo("short-answer")
                rule.onNodeWithTag("short-answer").performTextInput(shortAnswer(known, wrong = miss))
                Espresso.closeSoftKeyboard()
                shot("short-answer")
                tap("check-answer")
                // Short answers are graded by a model. If it is unavailable the app says so and keeps the answer.
                val graded = waitForAny(listOf("verdict", "answer-error"), 120) == "verdict"
                scrollTo(if (graded) "verdict" else "answer-error")
                Thread.sleep(1200)
                shot(if (graded) "verdict-short-answer" else "short-answer-not-graded")
                sawShort = true
                if (!graded) break
            }
            tap("keep-going")
            rule.waitUntil(240_000) { !exists("keep-going") }
        }
        assertTrue("No multiple choice question was answered", sawChoice)

        // Building picker: pick, shuffle, save.
        tap("change-building")
        waitFor("archetype-lighthouse", 20)
        Thread.sleep(2500) // every thumbnail is drawn by city.js
        shot("building-picker")
        tapInDialog("surprise-me")
        tapInDialog("archetype-lighthouse")
        Thread.sleep(2500)
        shot("building-picker-chosen")
        rule.onNodeWithTag("surprise-me").performScrollTo()
        Thread.sleep(800)
        storeShot("store-building")
        tapInDialog("save-building")
        rule.waitUntil(20_000) { !exists("save-building") }
        scrollTo("change-building")
        Thread.sleep(1500)
        shot("course-new-building")

        // Delete the library course started above, while it is the one on screen.
        deleteOpenCourse()

        // Plan a course from a sentence. With the planner available a question arrives. Without it, the app offers to try again.
        waitFor("build-course", 30)
        rule.onNodeWithTag("prompt").performTextInput("I want to learn how DNS resolution works so that I can debug slow lookups.")
        Espresso.closeSoftKeyboard()
        shot("city-prompt")
        tap("build-course")
        waitForAny(listOf("delete-course", "check-answer", "try-again"), 30)
        shot("course-planning")
        val planned = waitForAny(listOf("check-answer", "try-again"), 240)
        Thread.sleep(800)
        shot(if (planned == "check-answer") "planned-course-question" else "course-planner-unavailable")
        deleteOpenCourse()

        curricula(app)
        you()

        // System back goes from a tab to Today. Log out is the last thing on You.
        Espresso.pressBack()
        waitFor("today-title", 20)
        press("tab-you")
        waitFor("you-title", 10)
        tap("log-out")
        waitFor("log-in", 15)
    }

    /** Today: the live question, a recall session from start to finish, then Continue and Up next. */
    private fun today() {
        // The heading is there once /api/today has answered, whatever the state of recall. The first answer of the day
        // can take a while: the Worker picks the day's questions, and may have to read a course's question bank first.
        waitFor("today-title", 240)
        Thread.sleep(2000) // the buildings are drawn by city.js
        shot("today")
        if (exists("recall-question")) storeShot("store-today")

        // The streak chip opens the streak in a sheet over Today. "Close" puts it away.
        if (exists("streak-chip")) {
            press("streak-chip")
            waitFor("streak-sheet", 10)
            Thread.sleep(1000)
            shot("streak-sheet")
            rule.onNodeWithTag("streak-close").performClick()
            rule.waitUntil(10_000) { !exists("streak-sheet") }
            waitFor("today-title", 10)
        }
        // The "Then:" row under the question opens the course that follows recall.
        if (exists("recall-question") && runCatching { scrollTo("then-course") }.isSuccess) {
            tap("then-course")
            waitForAny(listOf("check-answer", "try-again", "finished", "keep-going"), 240)
            Thread.sleep(1000)
            shot("then-course")
            streakOverCourse()
            press("back")
            waitFor("today-title", 20)
            waitFor("recall-question", 20)
        }
        if (exists("recall-question")) recall() else if (exists("recall-soon")) shot("today-no-recall-yet")

        if (exists("continue-card")) {
            tap("continue-course")
            // The course opens on a question, or the agent writes the next ones first.
            waitForAny(listOf("check-answer", "try-again", "finished", "keep-going"), 240)
            Thread.sleep(1000)
            shot("continue-course")
            streakOverCourse()
            press("back")
            waitFor("today-title", 20)
        }
        if (runCatching { scrollTo("up-next") }.isSuccess) {
            Thread.sleep(1200)
            shot("today-up-next")
            tap("up-next")
            waitFor("start-course", 30)
            shot("up-next-course")
            press("back")
            waitFor("today-title", 20)
        }
        if (exists("first-course")) {
            tap("plan-course")
            waitFor("build-course", 20)
            press("tab-today")
            waitFor("today-title", 20)
        }
    }

    private var sawStreakOverCourse = false

    /** On a course opened from Today the chip is still there. Its sheet opens over the course, and system back closes only the sheet. */
    private fun streakOverCourse() {
        if (sawStreakOverCourse || !exists("streak-chip")) return
        sawStreakOverCourse = true
        press("streak-chip")
        waitFor("streak-sheet", 10)
        Thread.sleep(800)
        shot("streak-sheet-over-course")
        Espresso.pressBack()
        rule.waitUntil(10_000) { !exists("streak-sheet") }
        assertTrue("The course is still open under the streak sheet", exists("back"))
    }

    private fun recall() {
        // Skipping for today swaps the question for the rest of Today, and "Do it anyway" brings it back.
        tap("skip-today")
        waitFor("do-it-anyway", 20)
        Thread.sleep(1200)
        shot("today-recall-skipped")
        tap("do-it-anyway")
        waitFor("recall-question", 20)

        // The first answer is sent from Today, which starts the session. The tab bar steps aside.
        if (exists("recall-option-1")) {
            val known = recallKey()
            tap("recall-option-${recallOption(known, otherwise = 1)}")
            shot("today-option-selected")
            tap("recall-check")
            waitFor("recall-verdict", 60)
            assertTrue("The tab bar is hidden during a session", !exists("tab-today"))
            Thread.sleep(1200)
            noteVerdict()
            press("recall-next")
            rule.waitUntil(20_000) { !exists("recall-verdict") }
        } else if (exists("recall-short-answer")) {
            // The first question can be a short answer. It starts the session the same way.
            val known = recallKey()
            scrollTo("recall-short-answer")
            rule.onNodeWithTag("recall-short-answer").performTextInput(shortAnswer(known, wrong = false))
            Espresso.closeSoftKeyboard()
            shot("recall-short-answer")
            tap("recall-check")
            if (waitForAny(listOf("recall-verdict", "recall-error"), 120) == "recall-verdict") {
                assertTrue("The tab bar is hidden during a session", !exists("tab-today"))
                Thread.sleep(1200)
                noteVerdict(short = true)
                press("recall-next")
                rule.waitUntil(20_000) { !exists("recall-verdict") }
            }
        }

        // Skip a question: nothing is recorded and the set moves on.
        if (exists("recall-skip") && exists("recall-question")) {
            Thread.sleep(800)
            shot("recall-question")
            val before = text("recall-count")
            press("recall-skip")
            rule.waitUntil(20_000) { exists("recall-done") || text("recall-count") != before }
        }

        // Close the session part of the way through. The rest waits on Today, and answering there carries on.
        if (exists("recall-close")) {
            press("recall-close")
            waitFor("tab-today", 20)
            waitFor("recall-question", 20)
            Thread.sleep(1200)
            shot("today-recall-in-progress")
        }

        answerUntilDone()
        Thread.sleep(1200)
        shot("recall-done")
        storeShot("store-recall-done")
        if (exists("recall-more")) {
            press("recall-more")
            waitFor("recall-question", 30)
            Thread.sleep(800)
            shot("recall-more-questions")
            answerUntilDone()
        }
        press("recall-finish")
        waitFor("tab-today", 20)
        waitFor("week-strip", 20)
        Thread.sleep(1500)
        shot("today-recall-done")
        storeShot("store-today-after")
    }

    private val mathCard = hasTestTag("course-card") and hasText(MATH_COURSE, substring = true)

    /** Formulas in a question and in its verdict, when the learner has the demo's math course. */
    private fun math() {
        if (runCatching { rule.onNode(hasScrollToNodeAction()).performScrollToNode(mathCard) }.isFailure) return
        rule.onNode(mathCard).performClick()
        if (waitForAny(listOf("check-answer", "try-again", "finished", "keep-going"), 240) == "check-answer") {
            settleMath()
            toTop("question", margin = 12)
            shot("math-question")
            if (exists("option-1")) {
                tap("option-${option(mathKey(), "option", wrong = false) ?: 1}")
                Thread.sleep(600)
                shot("math-option-selected")
                tap("check-answer")
                waitFor("verdict", 60)
                settleMath()
                frameVerdict()
                shot("math-verdict")
            }
        }
        press("back")
        waitFor("build-course", 20)
    }

    /** Every question of the math course in order: the stem, then the verdict. */
    private fun mathGallery() {
        waitFor("today-title", 240)
        press("tab-city")
        waitFor("build-course", 30)
        Espresso.closeSoftKeyboard()
        scrollTo("course-card", mathCard)
        rule.onNode(mathCard).performClick()
        for (number in 1..23) {
            // The round ends early if a question could not be graded.
            if (waitForAny(listOf("check-answer", "try-again", "finished"), 240) != "check-answer") return
            val name = "math-%02d".format(number)
            settleMath()
            toTop("question", margin = 12)
            picture("$name-stem")
            val known = mathKey()
            if (exists("option-0")) {
                tap("option-${option(known, "option", wrong = number == 1) ?: 1}")
                tap("check-answer")
                waitFor("verdict", 60)
            } else {
                scrollTo("short-answer")
                // The key is the reference answer, which has LaTeX in it. A learner would type it plainly.
                rule.onNodeWithTag("short-answer").performTextInput(shortAnswer(known, wrong = false).replace(Regex("""\\[()\[\]]"""), "").replace("\\", ""))
                Espresso.closeSoftKeyboard()
                // A model grades a short answer. Without a verdict within a minute the gallery goes without this one,
                // and stops, since the course only moves on from an answered question.
                tap("check-answer")
                if (runCatching { waitFor("verdict", 60) }.isFailure) return
            }
            settleMath()
            frameVerdict()
            picture("$name-verdict")
            tap("keep-going")
            rule.waitUntil(240_000) { !exists("keep-going") }
        }
    }

    private fun mathKey() = key("/course?title=" + URLEncoder.encode(MATH_COURSE, "UTF-8"))

    /** Waits until every formula on the screen has been laid out and drawn. */
    private fun settleMath() {
        Thread.sleep(600)
        runCatching { rule.waitUntil(20_000) { !exists("math-pending") } }
        Thread.sleep(1200)
    }

    /** Scrolls so the marked options and the verdict under them are on screen together, or as much of the verdict as fits. */
    private fun frameVerdict() {
        val page = rule.onAllNodes(hasScrollToNodeAction()).onFirst()
        toTop(if (exists("option-0")) "option-0" else "question", margin = 12)
        if (!exists("keep-going")) return
        val top = rule.onNodeWithTag("verdict", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.top
        val bottom = rule.onNodeWithTag("keep-going").fetchSemanticsNode().boundsInRoot.bottom
        val frame = page.fetchSemanticsNode().boundsInRoot
        val gap = 24 * instrumentation.targetContext.resources.displayMetrics.density
        val distance = minOf(bottom + gap - frame.bottom, top - gap - frame.top)
        if (distance > 0) {
            page.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, distance) }
            rule.waitForIdle()
        }
        Thread.sleep(600)
    }

    private var sawRight = false
    private var sawWrong = false
    private var sawShortRecall = false
    private var recallAsked = 0
    private var recallAnswered = 0

    /** Answers whatever is asked, on Today or in the session, until the finished screen shows. */
    private fun answerUntilDone() {
        repeat(60) {
            if (waitForAny(listOf("recall-done", "recall-question"), 60) == "recall-done") return
            recallAsked += 1
            val known = recallKey()
            if (exists("recall-option-0")) {
                // Without the answer key: different options in turn, so that some answers are right and some are wrong.
                val pick = recallOption(known, otherwise = (0..3).map { (recallAsked + it) % 4 }.first { exists("recall-option-$it") })
                tap("recall-option-$pick")
                if (recallAsked == 2) shot("recall-option-selected")
                check()
                waitFor("recall-verdict", 60)
            } else {
                scrollTo("recall-short-answer")
                rule.onNodeWithTag("recall-short-answer").performTextInput(shortAnswer(known, wrong = recallAnswered == WRONG_TURN))
                Espresso.closeSoftKeyboard()
                if (!sawShortRecall) shot("recall-short-answer")
                check()
                // Short answers are graded by a model. If it is unavailable the app says so, and the question can be skipped.
                if (waitForAny(listOf("recall-verdict", "recall-error"), 120) == "recall-error") {
                    shot("recall-short-answer-not-graded")
                    val before = text("recall-count")
                    press("recall-skip")
                    rule.waitUntil(20_000) { exists("recall-done") || text("recall-count") != before }
                    return@repeat
                }
            }
            Thread.sleep(1000)
            noteVerdict(short = !exists("recall-option-0"))
            press("recall-next")
            rule.waitUntil(20_000) { !exists("recall-verdict") }
        }
        waitFor("recall-done", 10)
    }

    /** The key to the open recall question, when there is a helper. Every call is one more recall answer. */
    private fun recallKey(): Key? {
        recallAnswered += 1
        return key("/recall")
    }

    /** The option to tap: the right one, or a wrong one on the turn the test misses on purpose. Without a key, `otherwise`. */
    private fun recallOption(known: Key?, otherwise: Int): Int = option(known, "recall-option", wrong = recallAnswered == WRONG_TURN) ?: otherwise

    private fun option(known: Key?, prefix: String, wrong: Boolean): Int? {
        val right = known?.index?.takeIf { exists("$prefix-$it") } ?: return null
        return if (wrong) (1..3).map { (right + it) % 4 }.firstOrNull { exists("$prefix-$it") } ?: right else right
    }

    private fun shortAnswer(known: Key?, wrong: Boolean): String =
        known?.takeIf { it.index == null && !wrong }?.answer?.takeIf { it.isNotBlank() }
            ?: "The control plane decides what should run and where, and each node's kubelet makes it so."

    /** "Check" is in the question's card on Today, and under the question in a session. */
    private fun check() = if (exists("tab-today")) tap("recall-check") else press("recall-check")

    /** Takes a picture of the first right answer, the first wrong one and the first short answer. */
    private fun noteVerdict(short: Boolean = false) {
        val right = text("recall-verdict") == "You got it"
        if (short && !sawShortRecall) {
            sawShortRecall = true
            scrollTo("recall-verdict")
            shot("recall-verdict-short-answer")
        } else if (right && !sawRight) {
            sawRight = true
            shot("recall-verdict-right")
        } else if (!right && !sawWrong) {
            sawWrong = true
            shot("recall-verdict-wrong")
        }

        // The store picture is a right answer with the line that says when the subtopic comes back.
        // A later one replaces it when that line sits higher on the screen, so a crop from the top keeps it.
        if (right && exists("verdict-note")) {
            val bottom = rule.onAllNodesWithTag("verdict-note").onFirst().fetchSemanticsNode().boundsInRoot.bottom
            if (bottom < storeVerdictBottom) {
                storeVerdictBottom = bottom
                storeShot("store-recall-right")
            }
        }
    }
    private var storeVerdictBottom = Float.MAX_VALUE

    /**
     * "Recall this course" on the Kubernetes demo course, which has passed modules: the session opens over the course
     * with its pips, one question is answered, and closing it lands back on the course. Skipped when the learner has
     * no such course.
     */
    private fun courseRecall() {
        val kubernetes = hasTestTag("course-card") and hasText("Kubernetes architecture", substring = true)
        if (runCatching { rule.onNode(hasScrollToNodeAction()).performScrollToNode(kubernetes) }.isFailure) return
        rule.onAllNodes(kubernetes).onFirst().performClick()
        // The course opens scrolled to its question. The Recall button is in the head, above it.
        waitForAny(listOf("check-answer", "try-again", "finished", "keep-going"), 240)
        scrollTo("course-recall")
        toTop("course-title", margin = 12)
        Thread.sleep(1500)
        shot("course-recall")
        tap("course-recall")
        waitForAny(listOf("recall-pips", "course-recall-error"), 60)
        assertTrue("The course's recall session opens: ${if (exists("course-recall-error")) text("course-recall-error") else ""}", exists("recall-pips"))
        assertTrue("The tab bar is hidden during a session", !exists("tab-today"))
        assertTrue("The count reads \"n of total\"", Regex("\\d+ of \\d+").matches(text("recall-count")))
        Thread.sleep(1200)
        shot("course-recall-session")

        // One answer, with the answer key when there is one. Today's set is finished by now, so its open question is this session's.
        val known = key("/recall")
        if (exists("recall-option-0")) {
            tap("recall-option-${option(known, "recall-option", wrong = false) ?: 0}")
            press("recall-check")
        } else {
            scrollTo("recall-short-answer")
            rule.onNodeWithTag("recall-short-answer").performTextInput(shortAnswer(known, wrong = false))
            Espresso.closeSoftKeyboard()
            press("recall-check")
        }
        if (waitForAny(listOf("recall-verdict", "recall-error"), 120) == "recall-verdict") {
            Thread.sleep(1200)
            shot("course-recall-verdict")
            press("recall-next")
            rule.waitUntil(20_000) { !exists("recall-verdict") }
        }
        Thread.sleep(800)
        shot(if (exists("recall-done")) "course-recall-done" else "course-recall-next")

        // Closing goes back to the course, not to Today.
        press(if (exists("recall-close")) "recall-close" else "recall-back-to-course")
        waitForAny(listOf("check-answer", "try-again", "finished", "keep-going"), 60)
        assertTrue("Back on the course", exists("back") && exists("tab-today"))
        scrollTo("course-recall")
        Thread.sleep(1000)
        shot("course-recall-closed")
        press("back")
        waitFor("build-course", 20)
    }

    /**
     * Curricula, from Today: make one from the tree, use it for daily recall, see it on Today, recall it, edit it and
     * delete it. "All your courses" loses its first course and gets it back. The source ends as it was found.
     */
    private fun curricula(app: ActivityScenario<MainActivity>) {
        press("tab-today")
        waitFor("today-title", 30)
        Thread.sleep(2000) // Today shows what it last knew, then catches up
        if (!exists("recall-source")) return
        val before = text("recall-source-label")
        openCurricula()
        // It shows in a store picture. This test finds its curriculum by name when it deletes it, so if the learner
        // already has one called that, this one gets a name of its own.
        val taken = rule.onAllNodes(hasContentDescription("Edit Platform interview", substring = true)).fetchSemanticsNodes().isNotEmpty()
        val name = if (taken) "Walkthrough ${System.currentTimeMillis() % 100_000}" else "Platform interview"
        Thread.sleep(1500)
        shot("curricula")

        // The session left open earlier carries on from here, and closing it comes back here.
        if (exists("carry-on")) {
            tap("carry-on")
            waitFor("recall-pips", 60)
            shot("curricula-carry-on")
            press("recall-close")
            waitFor("curricula-title", 20)
        }

        // A topic's box ticks all its courses, and taking one out again unticks it. The demo learner has one course per
        // topic, so the mixed state can't come up here: CurriculaTest covers it.
        val firstGroup = rule.onAllNodesWithTag("pick-group").onFirst()
        scrollTo("pick-group")
        firstGroup.performClick()
        assertTrue("The topic is ticked", isOn("pick-group", first = true))
        scrollTo("pick-course")
        shot("curricula-topic-ticked")
        tap("pick-course")
        assertTrue("The topic is no longer ticked in full", !isOn("pick-group", first = true))
        Thread.sleep(500)
        shot("curricula-topic-unticked")
        tap("pick-course")

        // Only the Kubernetes course, with a name. The pick outlives a change of tab and the screen being made again.
        val kubernetes = hasTestTag("pick-course") and hasText("Kubernetes architecture", substring = true)
        val other = hasTestTag("pick-course") and !hasText("Kubernetes architecture", substring = true)
        tick(other, on = false)
        tick(kubernetes, on = true)
        scrollTo("curriculum-name")
        rule.onNodeWithTag("curriculum-name").performTextInput(name)
        Espresso.closeSoftKeyboard()
        press("tab-library")
        waitFor("library-search", 30)
        press("tab-today")
        waitFor("today-title", 20)
        openCurricula()
        app.recreate()
        waitFor("curricula-title", 30)
        scrollTo("curriculum-name")
        assertEquals("The name outlives the screen", name, text("curriculum-name"))
        assertTrue("The pick outlives the screen", text("picker-count").endsWith("picked"))
        tap("pick-daily")
        shot("curricula-picked")
        tap("picker-save")
        waitForChip("use-daily", "Use $name for daily recall")
        rule.waitUntil(20_000) { isDaily(name) }
        Thread.sleep(800)
        toTop("curricula-title")
        shot("curricula-saved")
        storeShot("store-curricula")

        // Today draws from it.
        press("tab-today")
        rule.waitUntil(30_000) { recallingFrom() == name }
        Thread.sleep(1500)
        shot("today-curriculum")

        // Recall it: the same session screen, and closing it goes back to the curricula.
        openCurricula()
        tapChip("recall-now", "Recall $name now")
        waitForAny(listOf("recall-pips", "curricula-error"), 60)
        assertTrue("The curriculum's session opens: ${if (exists("curricula-error")) text("curricula-error") else ""}", exists("recall-pips"))
        assertTrue("The tab bar is hidden during a session", !exists("tab-today"))
        Thread.sleep(1000)
        shot("curriculum-session")
        val known = key("/recall")
        if (exists("recall-option-0")) {
            tap("recall-option-${option(known, "recall-option", wrong = false) ?: 0}")
        } else {
            scrollTo("recall-short-answer")
            rule.onNodeWithTag("recall-short-answer").performTextInput(shortAnswer(known, wrong = false))
            Espresso.closeSoftKeyboard()
        }
        press("recall-check")
        if (waitForAny(listOf("recall-verdict", "recall-error"), 120) == "recall-verdict") {
            Thread.sleep(1000)
            shot("curriculum-session-verdict")
            press("recall-next")
            rule.waitUntil(20_000) { !exists("recall-verdict") }
        }
        // On to the end with skips, for the finished screen and its way back.
        while (!exists("recall-done")) {
            val count = text("recall-count")
            press("recall-skip")
            rule.waitUntil(20_000) { exists("recall-done") || text("recall-count") != count }
        }
        Thread.sleep(800)
        shot("curriculum-session-done")
        press("recall-back-to-curricula")
        waitFor("curricula-title", 20)

        // Edit it: another course and another name.
        val renamed = "$name again"
        tapChip("edit-curriculum", "Edit $name")
        waitFor("pick-group", 20)
        rule.waitUntil(20_000) { exists("curricula-title") && text("curricula-title") == name }
        shot("curriculum-edit")
        val more = runCatching { tick(other, on = true) }.isSuccess
        scrollTo("curriculum-name")
        rule.onNodeWithTag("curriculum-name").performTextReplacement(renamed)
        Espresso.closeSoftKeyboard()
        shot("curriculum-edited")
        tap("picker-save")
        waitForChip("edit-curriculum", "Edit $renamed")
        assertTrue("It is still the source after an edit", isDaily(renamed))
        if (more) assertTrue("It has another course", rule.onAllNodes(hasText("2 courses", substring = true)).fetchSemanticsNodes().isNotEmpty())

        // Back to the source it was, then delete in two steps.
        val source = hasTestTag("use-daily") and hasContentDescription("Use $before for daily recall")
        scrollTo("use-daily", source)
        rule.onNode(source).performClick()
        rule.waitUntil(20_000) { isDaily(before) }
        shot("curricula-source-back")
        tapChip("edit-curriculum", "Edit $renamed")
        waitFor("pick-group", 20)
        tap("picker-delete")
        assertEquals("Delete this curriculum?", rule.onNodeWithTag("picker-delete").fetchSemanticsNode().config.getOrNull(SemanticsProperties.Text)?.joinToString("") { it.text })
        shot("curriculum-delete")
        tap("picker-delete")
        waitFor("use-daily", 20)
        rule.waitUntil(20_000) { rule.onAllNodes(hasContentDescription("Edit $renamed")).fetchSemanticsNodes().isEmpty() }

        // "All your courses" is edited in the same picker. Take the first course out and put it back.
        repeat(2) { turn ->
            tap("edit-curriculum") // the first row is always "All your courses"
            rule.waitUntil(20_000) { exists("curricula-title") && text("curricula-title") != "Curricula" }
            waitFor("pick-course", 20)
            tap("pick-course")
            if (turn == 0) shot("curricula-edit-all")
            tap("picker-save")
            rule.waitUntil(20_000) { exists("curricula-title") && text("curricula-title") == "Curricula" }
            waitFor("use-daily", 20)
            Thread.sleep(1500)
            if (turn == 0) shot("curricula-all-changed")
        }

        press("tab-today")
        rule.waitUntil(30_000) { recallingFrom() == before }
    }

    /** What Today says it draws from, or null while it isn't there. The words are inside a row that is one button. */
    private fun recallingFrom() = if (exists("recall-source")) text("recall-source-label") else null

    private fun openCurricula() {
        tap("recall-source")
        waitFor("curricula-title", 30)
        waitFor("use-daily", 30)
    }

    /** Ticks or unticks every course that matches. */
    private fun tick(courses: SemanticsMatcher, on: Boolean) {
        scrollTo("pick-course", courses)
        val nodes = rule.onAllNodes(courses)
        repeat(nodes.fetchSemanticsNodes().size) { at ->
            val ticked = nodes[at].fetchSemanticsNode().config.getOrNull(SemanticsProperties.ToggleableState) == androidx.compose.ui.state.ToggleableState.On
            if (ticked != on) nodes[at].performScrollTo().performClick()
            rule.waitForIdle()
        }
    }

    private fun waitForChip(tag: String, label: String) =
        rule.waitUntil(20_000) { runCatching { scrollTo(tag, hasTestTag(tag) and hasContentDescription(label)) }.isSuccess }

    private fun tapChip(tag: String, label: String) {
        val chip = hasTestTag(tag) and hasContentDescription(label)
        scrollTo(tag, chip)
        rule.onNode(chip).performClick()
        rule.waitForIdle()
    }

    /** Whether daily recall draws from the curriculum with this label. */
    private fun isDaily(label: String) = rule.onAllNodes(hasTestTag("use-daily") and hasContentDescription("Use $label for daily recall"))
        .fetchSemanticsNodes().firstOrNull()?.config?.getOrNull(SemanticsProperties.Selected) == true

    /** You: the streak, Stats, and the settings, which are changed and then put back. */
    private fun you() {
        press("tab-you")
        waitFor("daily-goal", 30)
        Thread.sleep(1200)
        shot("you")

        tap("open-stats")
        // The streak card sits above the chart, which may be below the fold until the page scrolls to it.
        waitForAny(listOf("streak-card", "activity-chart"), 30)
        Thread.sleep(1500)
        shot("stats")
        if (runCatching { scrollTo("streak-card") }.isSuccess) shot("stats-streak")
        scrollTo("activity-chart")
        rule.onNodeWithTag("activity-chart").performTouchInput { click(Offset(width - 4f, height / 2f)) }
        Thread.sleep(800)
        shot("stats-activity")
        if (runCatching { scrollToFirst("stat-course") }.isSuccess) {
            Thread.sleep(1200)
            shot("stats-by-course")
        }
        press("back")
        waitFor("you-title", 20)

        // Daily goal: pick another one, then the one it was.
        val goal = text("daily-goal-value")
        val other = if (goal.startsWith("15 ")) 20 else 15
        tap("daily-goal")
        waitFor("goal-$other", 10)
        shot("you-daily-goal")
        tap("goal-$other")
        rule.waitUntil(20_000) { text("daily-goal-value") == "$other questions" }
        shot("you-daily-goal-changed")
        tap("daily-goal")
        tap("goal-${goal.substringBefore(' ')}")
        rule.waitUntil(20_000) { text("daily-goal-value") == goal }

        // Short answers in recall: off and on again, or the other way round.
        val shortAnswers = isOn("short-answers")
        tap("short-answers")
        rule.waitUntil(20_000) { isOn("short-answers") != shortAnswers }
        shot("you-short-answers-changed")
        tap("short-answers")
        rule.waitUntil(20_000) { isOn("short-answers") == shortAnswers }

        // What daily recall draws from, and the way to change it. A Worker without curricula has a switch per course instead:
        // turn the first one off and back on, so every course ends on.
        if (runCatching { scrollTo("change-source") }.isSuccess) {
            Thread.sleep(800)
            shot("you-recall-source")
            tap("change-source")
            waitFor("use-daily", 30)
            press("back")
            waitFor("you-title", 20)
        } else if (runCatching { toTop("recall-courses", margin = 12) }.isSuccess) {
            Thread.sleep(1500)
            shot("you-recall-courses")
            assertTrue("The first course starts in daily recall", isOn("recall-course", first = true))
            tap("recall-course")
            rule.waitUntil(20_000) { !isOn("recall-course", first = true) }
            Thread.sleep(800)
            shot("you-recall-course-off")
            tap("recall-course")
            rule.waitUntil(20_000) { isOn("recall-course", first = true) }
        }
        scrollTo("log-out")
        shot("you-log-out")
    }

    // Helpers

    private fun exists(tag: String) = rule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

    private fun waitFor(tag: String, seconds: Int) = rule.waitUntilAtLeastOneExists(hasTestTag(tag), seconds * 1000L)

    private fun appears(tag: String, seconds: Int) = runCatching { waitFor(tag, seconds) }.isSuccess

    private fun waitForAny(tags: List<String>, seconds: Int): String {
        var found: String? = null
        rule.waitUntil(seconds * 1000L) { tags.firstOrNull(::exists)?.also { found = it } != null }
        return found!!
    }

    /** Scrolls the page until the element is on screen. Pages are lazy lists, so it may not exist until then. */
    private fun scrollTo(tag: String, matcher: SemanticsMatcher = hasTestTag(tag)) {
        val page = rule.onAllNodes(hasScrollToNodeAction()).onFirst()
        repeat(3) {
            if (runCatching { page.performScrollToNode(matcher) }.isSuccess) {
                rule.waitForIdle()
                return
            }
            // The page may still have been loading when the search went past. Go back to the top and look again.
            runCatching { page.performScrollToIndex(0) }
            Thread.sleep(1500)
        }
        page.performScrollToNode(matcher)
        rule.waitForIdle()
    }

    private fun scrollToFirst(tag: String) = scrollTo(tag)

    /** Taps a control that sits outside the scrolling page: a tab, the back control, the buttons under a recall question. */
    private fun press(tag: String) {
        rule.onAllNodesWithTag(tag).onFirst().performClick()
        rule.waitForIdle()
    }

    private fun isOn(tag: String, first: Boolean = false) =
        (if (first) rule.onAllNodesWithTag(tag).onFirst() else rule.onNodeWithTag(tag)).fetchSemanticsNode().config
            .getOrNull(SemanticsProperties.ToggleableState) == androidx.compose.ui.state.ToggleableState.On

    private fun tap(tag: String) {
        // Pages are lazy lists, so the element may not exist until the page has scrolled to it.
        runCatching { scrollTo(tag) }
        rule.onAllNodesWithTag(tag).onFirst().performClick()
        rule.waitForIdle()
    }

    /** The building picker is a dialog that scrolls on its own, so its buttons are brought into view directly. */
    private fun tapInDialog(tag: String) {
        rule.onNodeWithTag(tag).performScrollTo().performClick()
        rule.waitForIdle()
    }

    private fun text(tag: String): String {
        // Unmerged, so text inside a row that is one button, such as a setting's value, can be read on its own.
        val config = rule.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().config
        return config.getOrNull(SemanticsProperties.EditableText)?.text ?: config.getOrNull(SemanticsProperties.Text)?.joinToString("") { it.text }.orEmpty()
    }

    /** Waits until an element's text has stopped changing, so a search that is still on its way is not mistaken for the result. */
    private fun settle(tag: String) {
        var last = text(tag)
        var since = System.currentTimeMillis()
        rule.waitUntil(20_000) {
            val now = text(tag)
            if (now != last) { last = now; since = System.currentTimeMillis() }
            System.currentTimeMillis() - since > 1500
        }
    }

    private fun deleteOpenCourse() {
        // The course page scrolls to its question, so the delete link at the top may be off screen. tap() scrolls back to it.
        waitForAny(listOf("delete-course", "check-answer", "keep-going", "try-again", "finished"), 60)
        tap("delete-course")
        waitFor("confirm-delete", 10)
        shot("delete-course")
        tap("confirm-delete")
        waitFor("build-course", 30)
    }

    /** A picture for the store set. There is one of each, so a later one with the same name replaces the earlier one. */
    private fun storeShot(name: String) {
        shots.listFiles { file -> file.name.endsWith("-$name.png") }?.forEach { it.delete() }
        shot(name)
    }

    private fun storeExists(name: String) = shots.listFiles { file -> file.name.endsWith("-$name.png") }?.isNotEmpty() == true

    /** Scrolls the page so the element sits at its top, `margin` dp down, since the store pictures are cropped from the top. */
    private fun toTop(tag: String, margin: Int = 0) {
        val gap = margin * instrumentation.targetContext.resources.displayMetrics.density
        runCatching { scrollTo(tag) }
        val page = rule.onAllNodes(hasScrollToNodeAction()).onFirst()
        repeat(3) {
            val top = rule.onAllNodesWithTag(tag, useUnmergedTree = true).onFirst().fetchSemanticsNode().boundsInRoot.top
            val distance = top - page.fetchSemanticsNode().boundsInRoot.top - gap
            if (abs(distance) < 4f) return
            page.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, distance) }
            rule.waitForIdle()
        }
    }

    /** What the answer-key helper says about the question the learner is on. `index` is null for a short answer. */
    private class Key(val index: Int?, val answer: String)

    /** Asks the helper. Null when there is none, when it has no answer (404) or when it can't be reached. */
    private fun key(path: String): Key? {
        val base = arguments.getString("csKeyUrl")?.trimEnd('/') ?: return null
        return runCatching {
            val connection = URL(base + path).openConnection() as HttpURLConnection
            try {
                connection.connectTimeout = 3000
                connection.readTimeout = 5000
                if (connection.responseCode != 200) return null
                val json = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
                Key(if (json.optString("kind") == "mcq" && json.has("index")) json.getInt("index") else null, json.optString("answer"))
            } finally {
                connection.disconnect()
            }
        }.getOrNull()
    }

    private fun shot(name: String) {
        counter += 1
        picture("%02d-%s".format(counter, name))
    }

    /** A screenshot under exactly this name. */
    private fun picture(name: String) {
        runCatching { rule.waitForIdle() }
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: return
        File(shots, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
