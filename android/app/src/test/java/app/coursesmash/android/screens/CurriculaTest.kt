package app.coursesmash.android.screens

import androidx.compose.ui.state.ToggleableState
import app.coursesmash.android.screens.CurriculaModel.Companion.ALL
import app.coursesmash.android.screens.CurriculaModel.Companion.NEW
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CurriculaTest {
    private val worker = FakeWorker()
    private lateinit var recall: RecallModel

    private fun TestScope.model(): CurriculaModel {
        recall = RecallModel(worker, backgroundScope)
        return CurriculaModel(worker, backgroundScope, recall)
    }

    private fun TestScope.load(model: CurriculaModel): FakeWorker.Call {
        backgroundScope.launch { model.open() }
        runCurrent()
        return worker.take("GET", "/api/curricula")
    }

    private fun assertBody(expected: String, call: FakeWorker.Call) = assertEquals(Json.parseToJsonElement(expected), Json.parseToJsonElement(call.body!!))

    /** A named pick that was saved on the way to a recall the Worker then refused. */
    private fun TestScope.refused(model: CurriculaModel) {
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a"))
        model.change(NEW) { it.copy(name = "First") }
        model.recallPicked()
        runCurrent()
        answer(worker.take("POST", "/api/curricula"), curriculaJson(curriculumJson("1", "First", "a"), saved = "1"), 201)
        answer(worker.take("POST", "/api/recall/session"), """{"error":"No modules passed here yet.","next":{"id":"a","title":"A"}}""", 409)
        assertEquals("a", model.failure?.next?.id)
    }

    @Test
    fun `a new name alone sends no courses`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a", "b")))
        model.change("1") { it.copy(name = "New") }
        model.save("1") {}
        runCurrent()
        assertBody("""{"name":"New"}""", worker.take("PUT", "/api/curricula/1"))
    }

    @Test
    fun `changed courses send the whole list and nothing else`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a", "b")))
        model.toggle("1", listOf("c"))
        model.save("1") {}
        runCurrent()
        assertBody("""{"course_ids":["a","b","c"]}""", worker.take("PUT", "/api/curricula/1"))
    }

    @Test
    fun `a try after a lost save sends the same fields again, even put back`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        model.change("1") { it.copy(name = "New") }
        model.save("1") {}
        runCurrent()
        loseConnection(worker.take("PUT", "/api/curricula/1"))
        model.change("1") { it.copy(name = "Old") }
        // The change had been saved after all, and reading the list again must not undo the learner's.
        answer(load(model), curriculaJson(curriculumJson("1", "New", "a")))
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        assertEquals("Old", model.draft("1").now.name)
        model.save("1") {}
        runCurrent()
        val again = worker.take("PUT", "/api/curricula/1")
        assertBody("""{"name":"Old"}""", again)
        // Once a save is answered, only changes are sent again.
        answer(again, curriculaJson(curriculumJson("1", "Old", "a"), saved = "1"))
        model.toggle("1", listOf("b"))
        model.save("1") {}
        runCurrent()
        assertBody("""{"course_ids":["a","b"]}""", worker.take("PUT", "/api/curricula/1"))
    }

    @Test
    fun `a try after a lost change to all courses sends the same courses again`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(ALL, listOf("a"))
        model.save(ALL) {}
        runCurrent()
        val lost = worker.take("PUT", "/api/settings")
        assertBody("""{"recall_courses":{"a":false}}""", lost)
        loseConnection(lost)
        model.toggle(ALL, listOf("a"))
        model.save(ALL) {}
        runCurrent()
        assertBody("""{"recall_courses":{"a":true}}""", worker.take("PUT", "/api/settings"))
    }

    @Test
    fun `saving with nothing changed sends nothing and still finishes`() = runTest {
        val model = model()
        val list = curriculaJson(curriculumJson("1", "Old", "a"))
        answer(load(model), list)
        var saved = false
        model.save("1") { saved = true }
        runCurrent()
        val sent = worker.take("PUT", "/api/curricula/1")
        assertBody("{}", sent)
        answer(sent, list)
        assertTrue(saved)
        assertFalse(model.saving)
    }

    @Test
    fun `a new curriculum sends everything`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a"))
        model.change(NEW) { it.copy(daily = true) }
        model.save(NEW) {}
        runCurrent()
        assertBody("""{"name":"","course_ids":["a"],"daily":true}""", worker.take("POST", "/api/curricula"))
    }

    @Test
    fun `trying again on the same screen changes the curriculum already saved`() = runTest {
        val model = model()
        refused(model)
        model.change(NEW) { it.copy(name = "Second") }
        model.save(NEW) {}
        runCurrent()
        assertBody("""{"name":"Second"}""", worker.take("PUT", "/api/curricula/1"))
    }

    @Test
    fun `after leaving, the picker starts a new curriculum`() = runTest {
        val model = model()
        refused(model)
        model.leavePicker()
        answer(load(model), curriculaJson(curriculumJson("1", "First", "a")))
        assertEquals(CurriculaModel.Choice(), model.draft(NEW).now)
        model.toggle(NEW, listOf("b"))
        model.change(NEW) { it.copy(name = "Second") }
        model.save(NEW) {}
        runCurrent()
        assertBody("""{"name":"Second","course_ids":["b"]}""", worker.take("POST", "/api/curricula"))
    }

    @Test
    fun `an unsaved change made after a save becomes a new pick on leaving`() = runTest {
        val model = model()
        refused(model)
        model.toggle(NEW, listOf("b"))
        model.leavePicker()
        assertEquals(setOf("a", "b"), model.draft(NEW).now.picked)
        assertNull(model.draft(NEW).id)
    }

    @Test
    fun `leaving while Recall now is saving starts no session and keeps no id`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a"))
        model.change(NEW) { it.copy(name = "First") }
        model.recallPicked()
        runCurrent()
        val slow = worker.take("POST", "/api/curricula")
        recall.abandonStart()
        model.leavePicker()
        answer(slow, curriculaJson(curriculumJson("1", "First", "a"), saved = "1"), 201)
        assertTrue(worker.waiting.none { it.path == "/api/recall/session" })
        assertEquals(CurriculaModel.Draft(), model.draft(NEW))
        assertFalse(model.saving)
    }

    @Test
    fun `an unsaved pick outlives leaving and a reload`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a", "c"))
        model.change(NEW) { it.copy(name = "Mine") }
        model.leavePicker()
        answer(load(model), curriculaJson())
        assertEquals(CurriculaModel.Choice(setOf("a", "c"), "Mine"), model.draft(NEW).now)
    }

    @Test
    fun `one just like a lost new curriculum is never changed in its place`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a"))
        model.change(NEW) { it.copy(name = "Mine") }
        model.save(NEW) {}
        runCurrent()
        loseConnection(worker.take("POST", "/api/curricula"))
        // It never arrived, and another device has made one with the same name and courses.
        answer(load(model), curriculaJson(curriculumJson("1", "Mine", "a")))
        assertNull(model.draft(NEW).id)
        model.toggle(NEW, listOf("b"))
        model.save(NEW) {}
        runCurrent()
        assertBody("""{"name":"Mine","course_ids":["a","b"]}""", worker.take("POST", "/api/curricula"))
        assertTrue("Nothing else is sent", worker.waiting.isEmpty())
    }

    @Test
    fun `a new curriculum with no clear answer is sent again as a new one`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a"))
        model.save(NEW) {}
        runCurrent()
        answer(worker.take("POST", "/api/curricula"), """{"error":"Try later."}""", 503)
        model.save(NEW) {}
        runCurrent()
        assertBody("""{"name":"","course_ids":["a"]}""", worker.take("POST", "/api/curricula"))
        assertTrue(worker.waiting.isEmpty())
    }

    @Test
    fun `a list read before a save doesn't replace what the save brought`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a"))
        model.save(NEW) {}
        runCurrent()
        val slow = load(model)
        answer(worker.take("POST", "/api/curricula"), curriculaJson(curriculumJson("1", "", "a"), saved = "1"), 201)
        answer(slow, curriculaJson())
        assertEquals(listOf("1"), model.data?.curricula?.map { it.id })
    }

    @Test
    fun `an abandoned save doesn't reach the next account`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a"))
        model.change(NEW) { it.copy(name = "Theirs") }
        model.recallPicked()
        runCurrent()
        val slow = worker.take("POST", "/api/curricula")
        recall.abandonStart()
        recall.reset()
        model.reset()
        answer(slow, curriculaJson(curriculumJson("1", "Theirs", "a"), saved = "1"), 201)
        assertNull(model.data)
    }

    /** Curriculum 1's change to be the source was sent and lost. Then the learner picks curriculum 2 in the list. */
    private fun TestScope.choseAnotherAfterALostSave(model: CurriculaModel) {
        val list = curriculaJson(curriculumJson("1", "One", "a"), curriculumJson("2", "Two", "b"))
        answer(load(model), list)
        model.change("1") { it.copy(name = "Uno", daily = true) }
        model.save("1") {}
        runCurrent()
        val lost = worker.take("PUT", "/api/curricula/1")
        assertBody("""{"name":"Uno","daily":true}""", lost)
        loseConnection(lost)
        model.choose("2")
        runCurrent()
        answer(worker.take("PUT", "/api/settings"), """{"daily_goal":10,"short_answers":true,"time_zone":"UTC","recall_source":{"id":"2","label":"Two"}}""")
        answer(worker.take("GET", "/api/curricula"), list)
    }

    @Test
    fun `a source picked after a lost save isn't taken back by trying again`() = runTest {
        val model = model()
        choseAnotherAfterALostSave(model)
        assertFalse(model.draft("1").now.daily)
        model.save("1") {}
        runCurrent()
        assertBody("""{"name":"Uno"}""", worker.take("PUT", "/api/curricula/1"))
    }

    /** Daily recall draws from A. A save that makes B the source, and renames it, was sent and lost. */
    private fun TestScope.lostMakingBTheSource(model: CurriculaModel) {
        answer(load(model), curriculaJson(curriculumJson("A", "A", "a", daily = true), curriculumJson("B", "B", "b"), source = "A"))
        model.change("B") { it.copy(name = "Bee", daily = true) }
        model.save("B") {}
        runCurrent()
        val lost = worker.take("PUT", "/api/curricula/B")
        assertBody("""{"name":"Bee","daily":true}""", lost)
        loseConnection(lost)
    }

    private fun TestScope.assertTryingBAgainSends(expected: String, model: CurriculaModel) {
        model.save("B") {}
        runCurrent()
        assertBody(expected, worker.take("PUT", "/api/curricula/B"))
    }

    @Test
    fun `unticking the source in a later save isn't undone by trying an older one again`() = runTest {
        val model = model()
        lostMakingBTheSource(model)
        model.change("A") { it.copy(daily = false) }
        model.save("A") {}
        runCurrent()
        val untick = worker.take("PUT", "/api/curricula/A")
        assertBody("""{"daily":false}""", untick)
        answer(untick, curriculaJson(curriculumJson("A", "A", "a"), curriculumJson("B", "B", "b"), saved = "A"))
        assertFalse(model.draft("B").now.daily)
        assertTryingBAgainSends("""{"name":"Bee"}""", model)
    }

    @Test
    fun `a source ticked in a later save isn't taken back by trying an older one again`() = runTest {
        val model = model()
        lostMakingBTheSource(model)
        model.change(NEW) { it.copy(picked = setOf("c"), daily = true) }
        model.save(NEW) {}
        runCurrent()
        val tick = worker.take("POST", "/api/curricula")
        assertBody("""{"name":"","course_ids":["c"],"daily":true}""", tick)
        answer(tick, curriculaJson(curriculumJson("A", "A", "a"), curriculumJson("B", "B", "b"), curriculumJson("C", "", "c", daily = true), saved = "C", source = "C"), 201)
        assertFalse(model.draft("B").now.daily)
        assertTryingBAgainSends("""{"name":"Bee"}""", model)
    }

    @Test
    fun `a later save that didn't touch the source leaves an older one as it was`() = runTest {
        val model = model()
        lostMakingBTheSource(model)
        model.change("A") { it.copy(name = "Ay") }
        model.save("A") {}
        runCurrent()
        answer(worker.take("PUT", "/api/curricula/A"), curriculaJson(curriculumJson("A", "Ay", "a", daily = true), curriculumJson("B", "B", "b"), saved = "A", source = "A"))
        assertTryingBAgainSends("""{"name":"Bee","daily":true}""", model)
    }

    @Test
    fun `a later save that failed leaves an older one as it was`() = runTest {
        val model = model()
        lostMakingBTheSource(model)
        model.change("A") { it.copy(daily = false) }
        model.save("A") {}
        runCurrent()
        loseConnection(worker.take("PUT", "/api/curricula/A"))
        assertTryingBAgainSends("""{"name":"Bee","daily":true}""", model)
    }

    @Test
    fun `a tick made after picking a source counts`() = runTest {
        val model = model()
        choseAnotherAfterALostSave(model)
        model.change("1") { it.copy(daily = true) }
        model.save("1") {}
        runCurrent()
        assertBody("""{"name":"Uno","daily":true}""", worker.take("PUT", "/api/curricula/1"))
    }

    @Test
    fun `a pick never saved keeps its box when a source is picked`() = runTest {
        val model = model()
        model.change(NEW) { it.copy(daily = true) }
        choseAnotherAfterALostSave(model)
        assertTrue(model.draft(NEW).now.daily)
    }

    @Test
    fun `a source that couldn't be picked changes no draft`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "One", "a"), curriculumJson("2", "Two", "b")))
        model.change("1") { it.copy(daily = true) }
        model.choose("2")
        runCurrent()
        loseConnection(worker.take("PUT", "/api/settings"))
        assertTrue(model.draft("1").now.daily)
    }

    @Test
    fun `only one recall starts while a new pick is being saved for one`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("2", "Two", "b")))
        model.toggle(NEW, listOf("a"))
        model.change(NEW) { it.copy(name = "First") }
        model.recallPicked()
        runCurrent()
        val slow = worker.take("POST", "/api/curricula")
        model.recallNow("2")
        model.carryOn("s")
        runCurrent()
        assertTrue(worker.waiting.none { it.path == "/api/recall/session" })
        answer(slow, curriculaJson(curriculumJson("1", "First", "a"), curriculumJson("2", "Two", "b"), saved = "1"), 201)
        assertBody("""{"curriculum_id":"1"}""", worker.take("POST", "/api/recall/session"))
    }

    @Test
    fun `every failed refresh is read out`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        repeat(2) {
            model.notice = null // the screen clears it once it has been read out
            loseConnection(load(model))
            assertTrue(model.notice!!.startsWith(CurriculaModel.OUT_OF_DATE))
        }
    }

    @Test
    fun `a failed refresh keeps the list and says so`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        loseConnection(load(model))
        assertNotNull(model.loadError)
        assertEquals(1, model.data?.curricula?.size)
        answer(load(model), curriculaJson())
        assertNull(model.loadError)
    }

    @Test
    fun `trying again keeps the warning until the newer list is here`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        loseConnection(load(model))
        model.retry()
        runCurrent()
        assertTrue(model.retrying)
        assertNotNull("The old list looks current", model.loadError)
        assertEquals("Old", model.data?.curricula?.single()?.name)
        answer(worker.take("GET", "/api/curricula"), curriculaJson(curriculumJson("1", "New", "a")))
        assertEquals("New", model.data?.curricula?.single()?.name)
        assertNull(model.loadError)
        assertFalse(model.retrying)
    }

    @Test
    fun `trying again outlives the screen it was asked for on`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        val screen = backgroundScope.launch { model.open() }
        runCurrent()
        loseConnection(worker.take("GET", "/api/curricula"))
        model.retry()
        runCurrent()
        screen.cancel()
        runCurrent()
        answer(worker.take("GET", "/api/curricula"), curriculaJson(curriculumJson("1", "New", "a")))
        assertEquals("New", model.data?.curricula?.single()?.name)
    }

    @Test
    fun `every failed try is said again and leaves the way to try once more`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        loseConnection(load(model))
        repeat(2) {
            model.notice = null // the screen clears it once it has been read out
            model.retry()
            model.retry() // a second tap sends nothing
            runCurrent()
            loseConnection(worker.take("GET", "/api/curricula"))
            assertTrue(worker.waiting.isEmpty())
            assertTrue(model.notice!!.startsWith(CurriculaModel.OUT_OF_DATE))
            assertNotNull(model.loadError)
            assertFalse(model.retrying)
        }
    }

    @Test
    fun `leaving while the list is being read again keeps the warning`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        loseConnection(load(model))
        val screen = backgroundScope.launch { model.open() }
        runCurrent()
        screen.cancel()
        runCurrent()
        assertNotNull(model.loadError)
    }

    @Test
    fun `a first list that can't be read is said each time`() = runTest {
        val model = model()
        loseConnection(load(model))
        assertNotNull(model.notice)
        model.notice = null
        model.retry()
        runCurrent()
        assertNull("The working panel takes the error's place", model.loadError)
        loseConnection(worker.take("GET", "/api/curricula"))
        assertNotNull(model.loadError)
        assertNotNull(model.notice)
    }

    @Test
    fun `a newer read that fails gives a hung try's button back`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        loseConnection(load(model))
        model.retry()
        runCurrent()
        val hung = worker.take("GET", "/api/curricula")
        // The learner leaves and comes back, and the screen's own read fails at once.
        loseConnection(load(model))
        assertFalse(model.retrying)
        assertNotNull(model.loadError)
        model.retry()
        runCurrent()
        val again = worker.take("GET", "/api/curricula")
        // The hung one ends at last. It neither frees the button nor brings its list.
        answer(hung, curriculaJson(curriculumJson("1", "Older", "a")))
        assertTrue(model.retrying)
        assertEquals("Old", model.data?.curricula?.single()?.name)
        answer(again, curriculaJson(curriculumJson("1", "New", "a")))
        assertEquals("New", model.data?.curricula?.single()?.name)
        assertFalse(model.retrying)
        assertNull(model.loadError)
    }

    @Test
    fun `with no list yet, trying again works after a hung try too`() = runTest {
        val model = model()
        loseConnection(load(model))
        model.retry()
        runCurrent()
        worker.take("GET", "/api/curricula") // never answered
        loseConnection(load(model))
        assertNotNull(model.loadError)
        model.retry()
        runCurrent()
        answer(worker.take("GET", "/api/curricula"), curriculaJson(curriculumJson("1", "New", "a")))
        assertEquals("New", model.data?.curricula?.single()?.name)
        assertFalse(model.retrying)
    }

    /** The session runs out during this change. The next login must find nothing of it. */
    private fun TestScope.assertExpiryIsSilent(method: String, path: String, change: CurriculaModel.() -> Unit) {
        val model = model()
        worker.onUnauthorized = { recall.reset(); model.reset() }
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        model.change()
        runCurrent()
        answer(worker.take(method, path), """{"error":"Please log in."}""", 401)
        assertNull("It would be read out after the next login", model.notice)
        assertNull(model.failure)
        assertFalse(model.saving)
        assertNull(model.data)
    }

    @Test
    fun `a session that runs out during a save says nothing later`() = runTest {
        assertExpiryIsSilent("PUT", "/api/curricula/1") { change("1") { it.copy(name = "New") }; save("1") {} }
    }

    @Test
    fun `a session that runs out during a delete says nothing later`() = runTest {
        assertExpiryIsSilent("DELETE", "/api/curricula/1") { delete("1") {} }
    }

    @Test
    fun `a session that runs out while picking a source says nothing later`() = runTest {
        assertExpiryIsSilent("PUT", "/api/settings") { choose("1") }
    }

    @Test
    fun `signing out drops a try on its way`() = runTest {
        val model = model()
        answer(load(model), curriculaJson(curriculumJson("1", "Old", "a")))
        loseConnection(load(model))
        model.retry()
        runCurrent()
        val late = worker.take("GET", "/api/curricula")
        model.reset()
        answer(late, curriculaJson(curriculumJson("1", "Old", "a")))
        assertNull(model.data)
        assertNull(model.loadError)
        assertFalse(model.retrying)
    }

    @Test
    fun `a topic with some of its courses picked is mixed`() {
        val topic = listOf("a", "b")
        assertEquals(ToggleableState.Off, tickOf(topic, setOf("c")))
        assertEquals(ToggleableState.Indeterminate, tickOf(topic, setOf("a", "c")))
        assertEquals(ToggleableState.On, tickOf(topic, setOf("a", "b")))
    }

    @Test
    fun `a mixed topic ticks in full, then unticks in full`() = runTest {
        val model = model()
        answer(load(model), curriculaJson())
        model.toggle(NEW, listOf("a"))
        model.toggle(NEW, listOf("a", "b"))
        assertEquals(setOf("a", "b"), model.draft(NEW).now.picked)
        model.toggle(NEW, listOf("a", "b"))
        assertTrue(model.draft(NEW).now.picked.isEmpty())
    }
}
