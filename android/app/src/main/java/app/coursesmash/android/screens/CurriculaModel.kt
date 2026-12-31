package app.coursesmash.android.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.coursesmash.android.ApiClient
import app.coursesmash.android.ApiException
import app.coursesmash.android.Curricula
import app.coursesmash.android.Curriculum
import app.coursesmash.android.NextCourse
import app.coursesmash.android.messageOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * The curricula, and the choices being made in the course picker. It lives for the whole sign-in, so a pick that isn't
 * saved yet outlives a reload of the list, a rotation and a change of tab.
 *
 * A picker is named by a key: `NEW` for a new curriculum, `ALL` for "All your courses", or a curriculum's id.
 */
class CurriculaModel(private val api: ApiClient, private val scope: CoroutineScope, private val recall: RecallModel) {
    /** What a picker holds: the courses ticked, the name, and "Use for daily recall". */
    data class Choice(val picked: Set<String> = emptySet(), val name: String = "", val daily: Boolean = false)

    /**
     * `base` is what the Worker has, so only what differs from it is a change. `id` is the curriculum saved to, once
     * there is one. `left` is set when the learner went elsewhere with `unsure` still open. `sent` and `switched` are
     * the fields, and for "All your courses" the course ids, in a change that hasn't been answered: the Worker may
     * have it or not, so the next try sends them again even if they match `base`.
     */
    data class Draft(
        val now: Choice = Choice(),
        val base: Choice = Choice(),
        val id: String? = null,
        val unsure: Unsure? = null,
        val left: Boolean = false,
        val sent: Set<Field> = emptySet(),
        val switched: Set<String> = emptySet(),
    )

    enum class Field { Name, Courses, Daily }

    /** A new curriculum that was sent with no clear answer back: it may have been made. `before` is the ids known until then. */
    data class Unsure(val sent: Choice, val before: Set<String>)

    /** Why something didn't work, and where on the screen to say it: a picker's key, or `LIST`. */
    data class Failure(val place: String, val message: String, val next: NextCourse?)

    var data by mutableStateOf<Curricula?>(null)
        private set
    var loadError by mutableStateOf<String?>(null)
        private set
    var saving by mutableStateOf(false)
        private set
    var failure by mutableStateOf<Failure?>(null)
        private set

    /** Something for a screen reader to say once. The screen clears it. */
    var notice by mutableStateOf<String?>(null)

    private val drafts = mutableStateMapOf<String, Draft>()
    private var job: Job? = null

    /** Goes up with every reload and with everything the Worker sends, so a slower reload never overwrites something newer. */
    private var changes = 0

    /** Goes up when the learner leaves the new picker's screen. */
    private var visits = 0

    /** What the picker shows: the choice being made, or what is saved when nothing has been touched. */
    fun draft(key: String): Draft {
        drafts[key]?.let { return it }
        val saved = curriculum(key)?.let(::choiceOf) ?: Choice()
        return Draft(saved, saved, key.takeIf { it != NEW && it != ALL })
    }

    /** The curriculum a picker edits, or null for a new one or one that is gone. */
    fun curriculum(key: String): Curriculum? = if (key == ALL) data?.all else data?.curricula?.find { it.id == key }

    /** For a screen that has just opened: an error from before is over. */
    suspend fun open() {
        failure = null
        load()
    }

    /** Reads the list again. When that fails, `loadError` says so and the list stays as it was. */
    suspend fun load() {
        val mine = ++changes
        loadError = null
        try {
            val fresh = api.curricula()
            if (mine != changes) return
            take(fresh)
            // The learner left before it was clear whether this pick had been saved. It had, so it is no longer a pick.
            drafts[NEW]?.let { if (it.left && it.id != null) drafts.remove(NEW) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            if (mine != changes) return
            loadError = messageOf(failure)
            // Said every time, since the message may be on screen already.
            if (data != null) notice = "$OUT_OF_DATE ${messageOf(failure)}"
        }
    }

    /**
     * The learner has left the new picker's screen. What it saved stays saved, and coming back starts a new curriculum
     * instead of changing that one. A pick that isn't saved is kept.
     */
    fun leavePicker() {
        visits += 1
        release()
    }

    private fun release() {
        val draft = drafts[NEW] ?: return
        when {
            draft.id != null -> if (draft.now == draft.base) drafts.remove(NEW) else drafts[NEW] = Draft(draft.now)
            draft.unsure != null -> drafts[NEW] = draft.copy(left = true)
        }
    }

    fun change(key: String, to: (Choice) -> Choice) {
        if (saving) return
        val draft = draft(key)
        drafts[key] = draft.copy(now = to(draft.now))
        if (failure?.place == key) failure = null
    }

    /** Ticks these courses, or unticks them when all of them are ticked. */
    fun toggle(key: String, courses: Collection<String>) = change(key) {
        it.copy(picked = if (it.picked.containsAll(courses)) it.picked - courses.toSet() else it.picked + courses)
    }

    /** Drops what wasn't saved. */
    fun forget(key: String) {
        drafts.remove(key)
    }

    /** Makes daily recall draw from this curriculum, or from all courses when `id` is null. */
    fun choose(id: String?) = run(LIST) {
        val label = api.chooseSource(id).recallSource?.label
        // The newest choice wins: a save from before it, tried again, must not take daily recall back.
        for ((key, draft) in drafts.toMap()) {
            if (draft.id == null) continue
            val daily = draft.id == id
            drafts[key] = draft.copy(now = draft.now.copy(daily = daily), base = draft.base.copy(daily = daily), sent = draft.sent - Field.Daily)
        }
        if (label != null) notice = "Daily recall draws from $label."
        load()
    }

    fun save(key: String, saved: () -> Unit) = run(key) {
        if (key == ALL) {
            val draft = draft(key)
            val courses = data?.groups.orEmpty().flatMap { it.courses }
            val change = courses.filter { it.included != (it.id in draft.now.picked) || it.id in draft.switched }.associate { it.id to (it.id in draft.now.picked) }
            drafts[key] = draft.copy(switched = change.keys)
            api.saveSettings(recallCourses = change)
        } else {
            store(key)
        }
        drafts.remove(key)
        notice = "Saved."
        saved()
        if (key == ALL) load() // the settings don't come back with the list
    }

    fun delete(id: String, deleted: () -> Unit) = run(id) {
        val fresh = api.deleteCurriculum(id)
        drafts.remove(id)
        take(fresh)
        notice = "Deleted."
        deleted()
    }

    /** Starts a session on a saved curriculum. */
    fun recallNow(id: String) {
        if (saving || recall.busy) return
        failure = null
        recall.start({ api.recallCurriculum(id) }) { fail(LIST, it) }
    }

    /** Carries on with the session at the top of the list. */
    fun carryOn(session: String) {
        if (saving || recall.busy) return
        failure = null
        recall.start({ api.resumeRecall(session) }) { fail(LIST, it) }
    }

    /** Starts a session on the courses in the new picker. A name or "Use for daily recall" says to keep it, so then it is saved on the way. */
    fun recallPicked() {
        if (saving || recall.busy) return
        val draft = draft(NEW)
        val keep = draft.id != null || draft.now.name.isNotBlank() || draft.now.daily
        var id = ""
        failure = null
        recall.start(
            call = { if (keep) api.recallCurriculum(id) else api.recallCourses(draft.now.picked) },
            prepare = {
                if (keep) {
                    saving = true
                    try {
                        id = store(NEW)
                        recall.refreshSoon() // it may be what daily recall draws from now, even if no session opens
                    } finally {
                        if (currentCoroutineContext().isActive) saving = false
                    }
                }
            },
            started = { if (keep) drafts.remove(NEW) },
        ) { fail(NEW, it) }
    }

    fun reset() {
        job?.cancel()
        job = null
        changes += 1
        drafts.clear()
        data = null
        loadError = null
        failure = null
        notice = null
        saving = false
    }

    /**
     * Saves a picker's choice and returns the curriculum's id. The draft remembers that id, so trying again after an
     * error changes the same curriculum instead of adding another, until the learner leaves the screen.
     */
    private suspend fun store(key: String): String {
        val visit = visits
        try {
            // An earlier try may have been saved with its answer lost on the way, so look for it before adding one.
            if (draft(key).unsure != null) {
                take(api.curricula())
                drafts[key]?.let { drafts[key] = it.copy(unsure = null) }
            }
            val draft = draft(key)
            val now = draft.now
            val id = draft.id
            // A change sends only what changed, so it can't undo something changed on another device.
            val send = buildSet {
                if (id == null || now.name != draft.base.name) add(Field.Name)
                if (id == null || now.picked != draft.base.picked) add(Field.Courses)
                if (now.daily != draft.base.daily) add(Field.Daily)
            } + draft.sent
            if (id != null) drafts[key] = draft.copy(sent = send)
            val known = data?.curricula.orEmpty().mapNotNull { it.id }.toSet()
            val saved = try {
                api.saveCurriculum(
                    id,
                    name = now.name.takeIf { Field.Name in send },
                    courseIds = now.picked.takeIf { Field.Courses in send },
                    daily = now.daily.takeIf { Field.Daily in send },
                )
            } catch (failure: ApiException) {
                // Only a 4xx says for certain that nothing was saved.
                if (id == null && failure.status !in 400..499) drafts[key] = this.draft(key).copy(unsure = Unsure(now, known))
                throw failure
            }
            val made = saved.id ?: id ?: throw ApiException(ApiException.GENERIC)
            val stored = saved.curricula.find { it.id == made }?.let(::choiceOf) ?: now
            drafts[key] = Draft(stored, stored, made)
            take(saved)
            return made
        } finally {
            if (key == NEW && visit != visits) release()
        }
    }

    /**
     * Whether an unsure save was made after all. Then the draft carries on with that curriculum, unless the learner has
     * been away since and changed the pick, which makes it a new one.
     */
    private fun resolve(draft: Draft, fresh: Curricula): Draft {
        val unsure = draft.unsure ?: return draft
        val made = fresh.curricula.find { it.id !in unsure.before && choiceOf(it).sameAs(unsure.sent) } ?: return draft
        val stored = choiceOf(made)
        return when {
            draft.now == unsure.sent -> draft.copy(now = stored, base = stored, id = made.id, unsure = null)
            draft.left -> Draft(draft.now)
            // Its place as the source can have been given away since, so that follows unless the learner changed it.
            else -> draft.copy(now = if (draft.now.daily == unsure.sent.daily) draft.now.copy(daily = stored.daily) else draft.now, base = stored, id = made.id, unsure = null)
        }
    }

    /** New data from the Worker. Every draft keeps the learner's changes and takes in what changed elsewhere. */
    private fun take(fresh: Curricula) {
        changes += 1
        data = fresh
        loadError = null
        val known = fresh.groups.flatMap { it.courses }.map { it.id }.toSet()
        for ((key, held) in drafts.toMap()) {
            val draft = resolve(held, fresh)
            val saved = (if (key == ALL) fresh.all else fresh.curricula.find { it.id == draft.id && draft.id != null })?.let(::choiceOf)
            when {
                saved != null -> drafts[key] = draft.copy(now = draft.follow(saved).within(known), base = saved)
                // Never saved, or saved and deleted since: either way it is a new one.
                key == NEW -> drafts[key] = draft.copy(now = draft.now.within(known), base = Choice(), id = null)
                else -> drafts.remove(key)
            }
        }
    }

    private fun choiceOf(c: Curriculum) = Choice(c.courseIds.toSet(), c.name.orEmpty(), c.daily)

    /** The draft's choice with what changed on the Worker since. What was sent and not answered stays as the learner has it. */
    private fun Draft.follow(fresh: Choice): Choice {
        val added = fresh.picked - base.picked - switched
        val removed = base.picked - fresh.picked - switched
        return Choice(
            picked = if (Field.Courses in sent) now.picked else now.picked + added - removed,
            name = if (Field.Name !in sent && now.name == base.name) fresh.name else now.name,
            daily = if (Field.Daily !in sent && now.daily == base.daily) fresh.daily else now.daily,
        )
    }

    /** Without courses that have been deleted. */
    private fun Choice.within(known: Set<String>) = copy(picked = picked intersect known)

    /** The Worker trims a name and closes up its spaces. */
    private fun Choice.sameAs(sent: Choice) = picked == sent.picked && name == sent.name.trim().replace(Regex("\\s+"), " ")

    private fun fail(place: String, error: Throwable) {
        failure = Failure(place, messageOf(error), (error as? ApiException)?.next)
        notice = messageOf(error)
    }

    /** One change at a time. Today follows, since any of them can change what it asks. */
    private fun run(place: String, work: suspend () -> Unit) {
        if (saving) return
        saving = true
        failure = null
        job = scope.launch {
            try {
                work()
                recall.refreshSoon()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                fail(place, error)
            } finally {
                if (isActive) saving = false
            }
        }
    }

    companion object {
        const val NEW = "new"
        const val ALL = "all"
        const val LIST = "list"
        const val OUT_OF_DATE = "This list may be out of date."
    }
}
