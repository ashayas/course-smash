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

    /** `base` is what the Worker has, so only what differs from it is a change. `id` is the curriculum saved to, once there is one. */
    data class Draft(val now: Choice = Choice(), val base: Choice = Choice(), val id: String? = null, val unsure: Unsure? = null)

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

    /** Goes up with every change and every reload, so a slower reload never overwrites something newer. */
    private var changes = 0

    /** What the picker shows: the choice being made, or what is saved when nothing has been touched. */
    fun draft(key: String): Draft {
        drafts[key]?.let { return it }
        val saved = curriculum(key)?.let(::choiceOf) ?: Choice()
        return Draft(saved, saved, key.takeIf { it != NEW && it != ALL })
    }

    /** The curriculum a picker edits, or null for a new one or one that is gone. */
    fun curriculum(key: String): Curriculum? = if (key == ALL) data?.all else data?.curricula?.find { it.id == key }

    /** For a screen that has just opened: an error from before is over, and so is a new pick that has been saved since. */
    suspend fun open() {
        failure = null
        drafts[NEW]?.let { if (it.id != null && it.now == it.base) drafts.remove(NEW) }
        load()
    }

    suspend fun load() {
        val mine = ++changes
        try {
            val fresh = api.curricula()
            if (mine != changes) return
            take(fresh)
            loadError = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            if (mine == changes && data == null) loadError = messageOf(failure)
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
        api.chooseSource(id)
        val fresh = api.curricula()
        take(fresh)
        notice = "Daily recall draws from ${fresh.source.label}."
    }

    fun save(key: String, saved: () -> Unit) = run(key) {
        if (key == ALL) {
            val picked = draft(key).now.picked
            val courses = data?.groups.orEmpty().flatMap { it.courses }
            api.saveSettings(recallCourses = courses.filter { it.included != (it.id in picked) }.associate { it.id to (it.id in picked) })
        } else {
            store(key)
        }
        drafts.remove(key)
        notice = "Saved."
        saved()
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
        failure = null
        recall.start({ api.recallCurriculum(id) }) { fail(LIST, it) }
    }

    /** Carries on with the session at the top of the list. */
    fun carryOn(session: String) {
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
                    changes += 1
                    try {
                        id = store(NEW)
                    } finally {
                        saving = false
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
     * error changes the same curriculum instead of adding another.
     */
    private suspend fun store(key: String): String {
        var draft = draft(key)
        // An earlier try may have been saved with its answer lost on the way, so look for it before adding one.
        draft.unsure?.let { lost ->
            val made = api.curricula().curricula.find { it.id !in lost.before && choiceOf(it).sameCourses(lost.sent) }
            draft = draft.copy(unsure = null, id = made?.id, base = made?.let(::choiceOf) ?: draft.base)
            drafts[key] = draft
        }
        val (now, base, id) = draft
        val known = data?.curricula.orEmpty().mapNotNull { it.id }.toSet()
        val saved = try {
            api.saveCurriculum(id, now.name, now.picked, now.daily.takeIf { it != base.daily })
        } catch (failure: ApiException) {
            // Only a 4xx says for certain that nothing was saved.
            if (id == null && failure.status !in 400..499) drafts[key] = draft.copy(unsure = Unsure(now, known))
            throw failure
        }
        val made = saved.id ?: id ?: throw ApiException(ApiException.GENERIC)
        val stored = saved.curricula.find { it.id == made }?.let(::choiceOf) ?: now
        drafts[key] = Draft(stored, stored, made)
        take(saved)
        return made
    }

    /** New data from the Worker. Every draft keeps the learner's changes and takes in what changed elsewhere. */
    private fun take(fresh: Curricula) {
        data = fresh
        val known = fresh.groups.flatMap { it.courses }.map { it.id }.toSet()
        for ((key, draft) in drafts.toMap()) {
            val saved = (if (key == ALL) fresh.all else fresh.curricula.find { it.id == draft.id && draft.id != null })?.let(::choiceOf)
            when {
                saved != null -> drafts[key] = draft.copy(now = draft.now.follow(draft.base, saved).within(known), base = saved)
                // Never saved, or saved and deleted since: either way it is a new one.
                key == NEW -> drafts[key] = draft.copy(now = draft.now.within(known), base = Choice(), id = null)
                else -> drafts.remove(key)
            }
        }
    }

    private fun choiceOf(c: Curriculum) = Choice(c.courseIds.toSet(), c.name.orEmpty(), c.daily)

    private fun Choice.follow(base: Choice, fresh: Choice) = Choice(
        picked = picked + (fresh.picked - base.picked) - (base.picked - fresh.picked),
        name = if (name == base.name) fresh.name else name,
        daily = if (daily == base.daily) fresh.daily else daily,
    )

    /** Without courses that have been deleted. */
    private fun Choice.within(known: Set<String>) = copy(picked = picked intersect known)

    /** The Worker trims a name and closes up its spaces. */
    private fun Choice.sameCourses(sent: Choice) = picked == sent.picked && name == sent.name.trim().replace(Regex("\\s+"), " ")

    private fun fail(place: String, error: Throwable) {
        failure = Failure(place, messageOf(error), (error as? ApiException)?.next)
    }

    /** One change at a time. Today follows, since any of them can change what it asks. */
    private fun run(place: String, work: suspend () -> Unit) {
        if (saving) return
        saving = true
        failure = null
        changes += 1
        job = scope.launch {
            try {
                work()
                saving = false
                recall.refresh()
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
    }
}
