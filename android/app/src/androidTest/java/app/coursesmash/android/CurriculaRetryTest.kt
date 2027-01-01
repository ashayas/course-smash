package app.coursesmash.android

import android.app.Application
import android.view.accessibility.AccessibilityEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.coursesmash.android.screens.Announce
import app.coursesmash.android.screens.CurriculaModel
import app.coursesmash.android.screens.CurriculaScreen
import app.coursesmash.android.screens.EditCurriculumScreen
import app.coursesmash.android.ui.LocalStill
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * "Try again" under "This list may be out of date", on the list and on both edit screens. The server is in this test and
 * holds each answer until it is told, so there are always frames between the tap and the answer. What counts is that the
 * list on screen changes: the message going away says nothing about that. The same server shows what a late save does.
 */
@RunWith(AndroidJUnit4::class)
class CurriculaRetryTest {
    @get:Rule
    val rule = createComposeRule()

    private val server = SlowServer()
    private val said = CopyOnWriteArrayList<String>()
    private val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
    private lateinit var model: AppModel
    private var visit by mutableIntStateOf(0)

    @Before
    fun setUp() {
        automation.setOnAccessibilityEventListener { event ->
            if (event.eventType == AccessibilityEvent.TYPE_ANNOUNCEMENT) said += event.text.joinToString(" ")
        }
        AppModel.baseUrlOverride = server.url
        rule.runOnUiThread { model = AppModel(InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application) }
    }

    @After
    fun tearDown() {
        automation.setOnAccessibilityEventListener(null)
        AppModel.baseUrlOverride = null
        server.close()
    }

    @Test
    fun theListIsReadAgain() = retries(old = "Old name", new = "New name") { CurriculaScreen(model) }

    @Test
    fun aCurriculumBeingEditedIsReadAgain() = retries(old = "Old name", new = "New name") { EditCurriculumScreen(model, Route.EditCurriculum("1")) }

    @Test
    fun allYourCoursesBeingEditedAreReadAgain() = retries(old = "Old course", new = "New course") { EditCurriculumScreen(model, Route.EditCurriculum(CurriculaModel.ALL)) }

    /** A save is answered after the learner has gone to another tab and opened the same curriculum again. */
    @Test
    fun aLateSaveLeavesALaterVisitOpen() {
        rule.setContent {
            CompositionLocalProvider(LocalStill provides true) {
                (model.path.lastOrNull() as? Route.EditCurriculum)?.let { key(it) { EditCurriculumScreen(model, it) } }
            }
        }
        val old = list("Old name", "Old course")
        edit()
        server.answer(200, old)
        rule.waitUntil(WAIT) { shows("Old name") }
        saveWithDaily(asked = 2)

        rule.runOnUiThread { model.show(Tab.You) }
        rule.waitForIdle()
        edit()
        rule.waitForIdle()
        server.answer(200, old) // the save
        rule.waitUntil(WAIT) { !model.curricula.saving }
        server.answer(200, old) // the list, for the later visit
        rule.waitUntil(WAIT) { server.asked.get() == 3 }
        rule.waitForIdle()
        assertEquals("The late save closed the later visit", Route.EditCurriculum("1"), model.path.lastOrNull())
        assertTrue(shows("Old name"))

        // Its own save still closes it.
        saveWithDaily(asked = 4)
        server.answer(200, old)
        rule.waitUntil(WAIT) { model.path.lastOrNull() == Route.Curricula }
    }

    private fun edit() = rule.runOnUiThread {
        model.open(Route.Curricula)
        model.open(Route.EditCurriculum("1"))
    }

    private fun saveWithDaily(asked: Int) {
        for (tag in listOf("pick-daily", "picker-save")) {
            rule.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag("picker-bar"))
            rule.onNodeWithTag(tag).performScrollTo().performClick()
        }
        rule.waitUntil(WAIT) { server.asked.get() == asked }
        assertTrue(model.curricula.saving)
    }

    private fun retries(old: String, new: String, screen: @Composable () -> Unit) {
        rule.setContent {
            CompositionLocalProvider(LocalStill provides true) {
                Announce(model.curricula)
                key(visit) { screen() }
            }
        }
        server.answer(200, list("Old name", "Old course"))
        rule.waitUntil(WAIT) { shows(old) }

        // Coming back to the screen reads the list again, and that fails.
        rule.runOnUiThread { visit += 1 }
        server.answer(500, ERROR)
        rule.waitUntil(WAIT) { warned() && warnings() == 1 }

        // A try that fails too: the warning never goes, and it is said again.
        tryAgain(asked = 3, old)
        server.answer(500, ERROR)
        rule.waitUntil(WAIT) { warnings() == 2 }
        rule.waitForIdle()
        assertTrue("The warning went although the list is still old", warned())
        assertTrue(shows(old))
        rule.onNodeWithTag("try-again").assertTextEquals("Try again")

        // A try that works: the list itself is the new one.
        tryAgain(asked = 4, old)
        server.answer(200, list("New name", "New course"))
        rule.waitUntil(WAIT) { shows(new) }
        rule.waitForIdle()
        assertFalse(shows(old))
        assertFalse(warned())
        assertEquals(2, warnings())
        assertEquals("One request for each visit and each try", 4, server.asked.get())
    }

    /** Taps "Try again" and lets half a second of frames pass with no answer. */
    private fun tryAgain(asked: Int, old: String) {
        rule.onNodeWithTag("try-again").performClick()
        rule.waitUntil(WAIT) { server.asked.get() == asked }
        rule.mainClock.advanceTimeBy(500)
        rule.waitForIdle()
        assertTrue("The warning went before a newer list arrived", warned())
        assertTrue(shows(old))
        rule.onNodeWithTag("try-again").assertTextEquals("Trying again...")
    }

    private fun shows(text: String) = rule.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty()
    private fun warned() = rule.onAllNodesWithTag("curricula-stale").fetchSemanticsNodes().isNotEmpty()
    private fun warnings() = said.count { it.startsWith(CurriculaModel.OUT_OF_DATE) }

    private fun list(name: String, course: String) =
        """{"source":{"id":null,"label":"All your courses"},"all":{"label":"All your courses","course_ids":["a"],"daily":true},""" +
            """"curricula":[{"id":"1","name":"$name","label":"$name","course_ids":["a"],"daily":false}],""" +
            """"groups":[{"title":"Topic","courses":[{"id":"a","title":"$course"}]}]}"""

    /** Answers one request at a time, each when the test gives it an answer. `asked` counts them. */
    private class SlowServer {
        private val socket = ServerSocket(0, 50, InetAddress.getByName("localhost"))
        private val answers = LinkedBlockingQueue<Pair<Int, String>>()
        val url = "http://localhost:${socket.localPort}"
        val asked = AtomicInteger()

        init {
            thread(isDaemon = true) {
                runCatching {
                    while (true) socket.accept().use { client ->
                        val lines = client.getInputStream().bufferedReader()
                        // Today is read again after a save. That isn't what is tested here, so it gets its answer at once.
                        val aside = lines.readLine().orEmpty().contains(" /api/today ")
                        var length = 0
                        while (true) {
                            val line = lines.readLine()
                            if (line.isNullOrEmpty()) break
                            if (line.startsWith("Content-Length:", ignoreCase = true)) length = line.substringAfter(':').trim().toInt()
                        }
                        repeat(length) { lines.read() }
                        if (!aside) asked.incrementAndGet()
                        val (status, body) = if (aside) 503 to "{}" else answers.take()
                        val bytes = body.toByteArray()
                        // A request that was cancelled may have hung up.
                        runCatching {
                            client.getOutputStream().run {
                                write("HTTP/1.1 $status Answer\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                                write(bytes)
                                flush()
                            }
                        }
                    }
                }
            }
        }

        fun answer(status: Int, body: String) = answers.put(status to body)
        fun close() = socket.close()
    }

    private companion object {
        const val WAIT = 10_000L
        const val ERROR = """{"error":"The list can't be read right now."}"""
    }
}
