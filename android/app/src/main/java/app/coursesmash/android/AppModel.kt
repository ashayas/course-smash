package app.coursesmash.android

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.coursesmash.android.art.CityEngine
import app.coursesmash.android.screens.CurriculaModel
import app.coursesmash.android.screens.RecallModel

/** The four tabs in the bar at the bottom. The app opens on Today. */
enum class Tab(val title: String) { Today("Today"), City("City"), Library("Library"), You("You") }

/** Screens pushed on top of a tab. */
sealed interface Route {
    data class Course(val id: String) : Route
    data class LibraryCourse(val id: String) : Route
    data object Stats : Route

    /** The curricula, and the picker that makes a new one. */
    data object Curricula : Route

    /** Changing one curriculum, or "All your courses" when `id` is CurriculaModel.ALL. */
    data class EditCurriculum(val id: String) : Route
}

class AppModel(application: Application) : AndroidViewModel(application) {
    val api = ApiClient(baseUrlOverride ?: BuildConfig.API_BASE_URL)
    val session = SessionStore(KeystoreSessionStorage(application), WorkerAuthService(api))
    val city = CityEngine(application)

    /** Daily recall and the streak, kept here so Today shows at once when the learner comes back to it. */
    val recall = RecallModel(api, viewModelScope)

    /** The curricula and the picks not saved yet, kept here so they outlive the screen. */
    val curricula = CurriculaModel(api, viewModelScope, recall)

    var tab by mutableStateOf(Tab.Today)
        private set
    val path = mutableStateListOf<Route>()

    /** The track the library opens on, as `#/library?track=` does on the web. */
    var libraryTrack by mutableStateOf("")
        private set

    private var config: AppConfig? = null
    private var catalog: Catalog? = null

    init {
        api.token = { session.token }
        api.onUnauthorized = { signOut() }
    }

    /** The learner is going to another screen. A session still opening here must not follow them, and a saved pick is done with. */
    private fun leaving() {
        recall.abandonStart()
        if (path.lastOrNull() == Route.Curricula) curricula.leavePicker()
    }

    fun show(tab: Tab, track: String = "") {
        leaving()
        libraryTrack = track
        path.clear()
        this.tab = tab
    }

    fun open(route: Route) {
        leaving()
        path.add(route)
    }

    fun back() {
        leaving()
        // Leaving the editor by going back drops what wasn't saved. Changing tab keeps it.
        (path.removeLastOrNull() as? Route.EditCurriculum)?.let { curricula.forget(it.id) }
    }

    /**
     * Back from this screen, unless the learner has already left it. Every visit has its own `Route`, so a save that
     * is answered late doesn't close a later visit to the same screen: that one is equal, but not the same.
     */
    fun leave(route: Route) {
        if (path.lastOrNull() === route) back()
    }

    /** Carries on with the session Today shows. It belongs to the curricula, so that is where closing it goes. */
    fun carryOn(session: String) = recall.resume(session) { if (path.lastOrNull() != Route.Curricula) path.add(Route.Curricula) }

    fun signOut() {
        session.signOut()
        path.clear()
        tab = Tab.Today
        catalog = null
        recall.reset()
        curricula.reset()
    }

    /** Starter ideas and the building picker's choices. Fetched once. */
    suspend fun loadConfig(): AppConfig = config ?: api.get<AppConfig>("/api/app").also { config = it }

    /** The library. Fetched once per sign-in, as the web app does per page load. */
    suspend fun loadCatalog(): Catalog = catalog ?: api.get<Catalog>("/api/catalog").also { catalog = it }

    companion object {
        /** Debug builds can point at a local `wrangler dev`. MainActivity sets this from an intent extra before the model exists. */
        var baseUrlOverride: String? = null
    }
}
