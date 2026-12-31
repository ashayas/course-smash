package app.coursesmash.android.screens

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RecallModelTest {
    private val worker = FakeWorker()

    private fun TestScope.model() = RecallModel(worker, backgroundScope)

    private fun TestScope.refresh(model: RecallModel): FakeWorker.Call {
        backgroundScope.launch { model.refresh() }
        runCurrent()
        return worker.take("GET", "/api/today")
    }

    private fun RecallModel.asking() = today?.recall?.question?.id

    @Test
    fun `an answer after signing out is dropped`() = runTest {
        val model = model()
        val slow = refresh(model)
        model.reset()
        answer(slow, todayJson("theirs"))
        assertNull(model.today)
    }

    @Test
    fun `a failure after signing out is dropped`() = runTest {
        val model = model()
        val slow = refresh(model)
        model.reset()
        loseConnection(slow)
        assertNull(model.loadError)
    }

    @Test
    fun `a failure before anything has loaded is shown`() = runTest {
        val model = model()
        loseConnection(refresh(model))
        assertNotNull(model.loadError)
    }

    @Test
    fun `a refresh from before an answer never brings the question back`() = runTest {
        val model = model()
        answer(refresh(model), todayJson("first"))
        val early = refresh(model)
        model.selected = 0
        model.check()
        runCurrent()
        val during = refresh(model)
        val sent = worker.take("POST", "/api/recall/first/answer")

        answer(during, todayJson("first")) // read before the Worker had the answer
        answer(sent, answerJson(next = "second"))
        answer(early, todayJson("first"))
        assertEquals("second", model.asking())
        assertEquals("first", model.question?.id) // its verdict is still on screen
        assertNotNull(model.verdict)

        // What couldn't be used is asked for once more.
        answer(worker.take("GET", "/api/today"), todayJson("second"))
        assertEquals("second", model.asking())
        assertTrue(worker.waiting.isEmpty())
    }

    @Test
    fun `a refresh that lands after a skip is asked again`() = runTest {
        val model = model()
        answer(refresh(model), todayJson("first"))
        val slow = refresh(model)
        model.skipQuestion()
        runCurrent()
        answer(worker.take("POST", "/api/recall/first/skip"), updateJson("second"))
        answer(slow, todayJson("first"))
        assertEquals("second", model.asking())
        answer(worker.take("GET", "/api/today"), todayJson("second"))
        assertEquals("second", model.asking())
    }

    @Test
    fun `five more doesn't open over the screen the learner went to`() = runTest {
        val model = model()
        answer(refresh(model), todayJson(null))
        model.more()
        runCurrent()
        val slow = worker.take("POST", "/api/recall/more")
        model.abandonStart()

        // Recall can start on the new screen at once.
        assertFalse(model.busy)
        model.startCourse("c") {}
        runCurrent()
        answer(slow, updateJson("added"))
        assertFalse(model.inSession)
        answer(worker.take("POST", "/api/courses/c/recall"), updateJson("course", scope = "course"))
        assertTrue(model.inSession)
        assertEquals("course", model.question?.id)

        // The five were added, so Today is read again.
        answer(worker.take("GET", "/api/today"), todayJson("added"))
        assertEquals("added", model.asking())
        assertEquals("course", model.question?.id)
    }

    @Test
    fun `five more opens when the learner stays`() = runTest {
        val model = model()
        answer(refresh(model), todayJson(null))
        model.more()
        runCurrent()
        answer(worker.take("POST", "/api/recall/more"), updateJson("added"))
        assertTrue(model.inSession)
        assertEquals("added", model.question?.id)
    }
}
