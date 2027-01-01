package app.coursesmash.android.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.coursesmash.android.ApiClient
import app.coursesmash.android.Recall
import app.coursesmash.android.RecallAnswer
import app.coursesmash.android.RecallQuestion
import app.coursesmash.android.RecallUpdate
import app.coursesmash.android.Streak
import app.coursesmash.android.Today
import app.coursesmash.android.messageOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Today: the recall set, the streak, and the course to carry on with. It lives for the whole sign-in,
 * so Today shows what it last knew at once and then catches up with the Worker.
 */
class RecallModel(private val api: ApiClient, private val scope: CoroutineScope) {
    var today by mutableStateOf<Today?>(null)
        private set
    var loadError by mutableStateOf<String?>(null)
        private set

    /** A session covers the screen from the first answer until the learner closes it. */
    var inSession by mutableStateOf(false)
        private set

    /** The verdict on screen, with the question it is for. `today.recall.question` is already the next one. */
    var verdict by mutableStateOf<RecallAnswer?>(null)
        private set
    private var answered by mutableStateOf<RecallQuestion?>(null)

    var selected by mutableStateOf<Int?>(null)
    var shortAnswer by mutableStateOf("")
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    /**
     * A session over one course ("Recall this course") or a curriculum: its own set, driven by what the Worker returns.
     * While there is one, the session screen shows it instead of Today's set. Closing it goes back to the page under it.
     */
    var session by mutableStateOf<RecallUpdate?>(null)
        private set

    /** Goes up with every change sent, and when one is dropped, so only the result of the latest is used. */
    private var changes = 0

    /** Goes up when a change has landed. A refresh asked for before that may show how things were before it. */
    private var landings = 0

    /** Goes up with every refresh, so of two on their way only the later one counts. */
    private var refreshes = 0

    /** True when a refresh couldn't be used, or is due, and has to wait for the change on its way. */
    private var refreshDue = false

    /** True while the change on its way will open a session over the screen it was asked for on. */
    private var opening = false

    /** Everything sent for this sign-in. Signing out cancels it. */
    private var requests = SupervisorJob(scope.coroutineContext[Job])

    val streak: Streak? get() = session?.streak ?: today?.streak

    /** The set on screen: the session's while there is one, otherwise Today's. */
    val recall: Recall? get() = session?.recall ?: today?.recall

    /** The question on screen: the one just answered while its verdict shows, otherwise the next one. */
    val question: RecallQuestion? get() = if (verdict != null) answered else recall?.question

    /** True once the learner has picked an option or written something, which is when "Check" appears. */
    val hasAnswer: Boolean get() = if (question?.options != null) selected != null else shortAnswer.isNotBlank()

    /**
     * Reads Today again. An answer from before a change is out of date, and would bring back the question just
     * answered, so then it asks once more.
     */
    suspend fun refresh() {
        val mine = ++refreshes
        while (true) {
            val before = landings
            val loaded = try {
                api.today()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (mine == refreshes && today == null) loadError = messageOf(failure)
                return
            }
            if (mine != refreshes) return
            if (busy) {
                refreshDue = true
                return
            }
            if (before != landings) continue
            // A new question clears what was picked for the old one. A session's question is not Today's.
            if (session == null && loaded.recall.question?.id != today?.recall?.question?.id) clearAnswer()
            today = loaded
            loadError = null
            return
        }
    }

    /** Something Today shows has changed on the Worker. Reads it again, after the change on its way if there is one. */
    fun refreshSoon() {
        if (busy) refreshDue = true else scope.launch(requests) { refresh() }
    }

    /** Sends the answer. From Today this is what starts the session. */
    fun check() {
        val question = recall?.question ?: return
        if (busy || verdict != null) return
        val response = if (question.options != null) {
            selected?.toString() ?: run { error = "Pick one of the options."; return }
        } else {
            shortAnswer.takeIf { it.isNotBlank() } ?: run { error = "Write an answer first."; return }
        }
        inSession = true
        change({ api.answerRecall(question.id, response) }) { result ->
            answered = question
            verdict = result
            take(result.streak, result.recall)
        }
    }

    /** On from the verdict to the next question, or to the finished screen when there is none. */
    fun next() {
        verdict = null
        answered = null
        clearAnswer()
    }

    fun skipQuestion() {
        val question = recall?.question ?: return
        if (verdict != null) return
        change({ api.skipRecall(question.id) }) { result ->
            clearAnswer()
            take(result.streak, result.recall)
        }
    }

    /**
     * Starts a session and opens it over the whole screen. `prepare` runs first, for a pick that is saved on the way.
     * If the learner goes somewhere else meanwhile (`abandonStart`), what `prepare` did stands and nothing opens.
     */
    fun start(call: suspend () -> RecallUpdate, prepare: suspend () -> Unit = {}, started: () -> Unit = {}, failed: (Throwable) -> Unit) = change(
        call = { current ->
            prepare()
            if (current()) call() else null
        },
        opens = true,
        failed = failed,
    ) { result ->
        next()
        session = result
        today = today?.copy(streak = result.streak)
        inSession = true
        started()
    }

    /** The learner has left the screen a session was opening from, so it must not open over the one they went to. */
    fun abandonStart() {
        if (!opening) return
        opening = false
        changes += 1
        busy = false
    }

    /** "Recall this course". A 409 says why there is nothing to ask, and goes to `failed` for the page to show under its Recall button. */
    fun startCourse(courseId: String, failed: (String) -> Unit) = start({ api.startCourseRecall(courseId) }) { failed(messageOf(it)) }

    /** Carries on with a session started earlier today. */
    fun resume(session: String, started: () -> Unit) = start({ api.resumeRecall(session) }, started = started) { error = messageOf(it) }

    /** Five more questions, then on with the session. A session gets five more from its own courses. */
    fun more() = change({ api.moreRecall(session?.recall?.session) }, opens = !inSession) { result ->
        next()
        take(result.streak, result.recall)
        inSession = result.recall.question != null
        if (!inSession) session = null
    }

    fun skipDay(skipped: Boolean) = change({ api.skipRecallDay(skipped) }) { result ->
        clearAnswer()
        take(result.streak, result.recall)
    }

    /**
     * Back to Today, or to the page a session was started from. Answers so far are kept by the Worker,
     * and the rest of the set waits there.
     */
    fun close() {
        // A result still on its way is for the session being closed, so it is dropped, as on sign-out. The Worker has
        // kept the answer, and Today asks again once the session is gone.
        changes += 1
        busy = false
        opening = false
        next()
        error = null
        inSession = false
        session = null
    }

    fun reset() {
        requests.cancel()
        requests = SupervisorJob(scope.coroutineContext[Job])
        refreshes += 1 // one asked for by a screen isn't in `requests`
        refreshDue = false
        close()
        today = null
        loadError = null
    }

    private fun clearAnswer() {
        selected = null
        shortAnswer = ""
        error = null
    }

    /** A session's set never becomes Today's, even if it arrives after the session has gone. */
    private fun take(streak: Streak, recall: Recall) {
        if (session != null) session = RecallUpdate(streak, recall)
        today = today?.let { it.copy(streak = streak, recall = if (recall.scope == "day") recall else it.recall) }
    }

    /**
     * One change at a time. Its result is dropped if the learner closed the session, left the screen it was `opening`
     * from or signed out while it was on its way. `call` is told whether its result is still wanted, and gives null to stop.
     */
    private fun <T : Any> change(
        call: suspend (current: () -> Boolean) -> T?,
        opens: Boolean = false,
        failed: (Throwable) -> Unit = { error = messageOf(it) },
        apply: (T) -> Unit,
    ) {
        if (busy) return
        busy = true
        opening = opens
        error = null
        val mine = ++changes
        scope.launch(requests) {
            try {
                val result = call { mine == changes }
                if (result != null && mine == changes) apply(result)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (mine == changes) failed(failure)
            } finally {
                if (isActive) landed(mine)
            }
        }
    }

    /** The Worker has made the change, or refused it. A dropped one may have been made too, so Today is read again. */
    private fun landed(change: Int) {
        landings += 1
        if (change == changes) {
            busy = false
            opening = false
        } else {
            refreshDue = true
        }
        if (refreshDue && !busy) {
            refreshDue = false
            refreshSoon()
        }
    }
}
