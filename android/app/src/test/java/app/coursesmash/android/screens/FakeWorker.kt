package app.coursesmash.android.screens

import app.coursesmash.android.ApiClient
import app.coursesmash.android.ApiException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent

/** Stands in for the Worker: every request waits until the test answers it, in whatever order the test likes. */
class FakeWorker : ApiClient("http://worker.test") {
    class Call(val method: String, val path: String, val body: String?) {
        val answer = CompletableDeferred<Pair<Int, String>>()
    }

    /** Requests the test hasn't answered yet, oldest first. */
    val waiting = mutableListOf<Call>()

    override suspend fun request(method: String, path: String, query: Map<String, String>, body: String?, authorized: Boolean): Pair<Int, String> =
        Call(method, path, body).also(waiting::add).answer.await().also {
            // As the real client does when the session has run out.
            if (it.first == 401 && authorized) {
                onUnauthorized()
                throw ApiException("Please log in.", 401)
            }
        }

    /** Takes the oldest waiting request to this endpoint, for answering later. */
    fun take(method: String, path: String): Call {
        val call = waiting.find { it.method == method && it.path == path }
            ?: throw AssertionError("No $method $path is waiting. Waiting: ${waiting.map { "${it.method} ${it.path}" }}")
        waiting.remove(call)
        return call
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
fun TestScope.answer(call: FakeWorker.Call, json: String, status: Int = 200) {
    call.answer.complete(status to json)
    runCurrent()
}

@OptIn(ExperimentalCoroutinesApi::class)
fun TestScope.loseConnection(call: FakeWorker.Call) {
    call.answer.completeExceptionally(ApiException(ApiException.OFFLINE))
    runCurrent()
}

private const val STREAK = """"streak":{"day":"2026-12-31","current":3,"label":"3 days"}"""

private fun recall(question: String?, scope: String) =
    """"recall":{"status":"${if (question == null) "done" else "ready"}","lead":"Lead","total":2,"scope":"$scope","source":{"label":"All your courses"}""" +
        (if (question == null) "}" else ""","question":{"id":"$question","kind":"mcq","prompt":"Prompt","options":["a","b"]}}""")

fun todayJson(question: String?) = """{"day":"2026-12-31",$STREAK,${recall(question, "day")}}"""

fun updateJson(question: String?, scope: String = "day") = """{$STREAK,${recall(question, scope)}}"""

fun answerJson(next: String?) = """{"result":{"response":"a","verdict":"correct","feedback":"Yes"},$STREAK,${recall(next, "day")}}"""

/** A list with the courses a, b and c, where a and b share a topic. `saved` is the id a save answers with, and `source` the curriculum daily recall draws from. */
fun curriculaJson(vararg curricula: String, saved: String? = null, source: String? = null) =
    """{${if (saved == null) "" else """"id":"$saved","""}"source":{"id":${source?.let { "\"$it\"" }},"label":"Source"},"all":{"label":"All your courses","course_ids":["a","b","c"],"daily":${source == null}},""" +
        """"curricula":[${curricula.joinToString(",")}],"groups":[{"title":"One","courses":[{"id":"a","title":"A"},{"id":"b","title":"B"}]},{"title":"Two","courses":[{"id":"c","title":"C"}]}]}"""

fun curriculumJson(id: String, name: String, vararg courses: String, daily: Boolean = false) =
    """{"id":"$id","name":"$name","label":"$name","course_ids":[${courses.joinToString(",") { "\"$it\"" }}],"daily":$daily}"""
