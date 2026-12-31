import SwiftUI

/// The four tabs in the bar at the bottom.
enum AppTab: String, CaseIterable, Identifiable {
    case today, city, library, you
    var id: String { rawValue }
    var title: String {
        switch self {
        case .today: return "Today"
        case .city: return "City"
        case .library: return "Library"
        case .you: return "You"
        }
    }
}

/// Screens pushed on top of a tab.
enum Route: Hashable {
    case course(String)
    case libraryCourse(String)
    case stats
    /// What recall draws from, and the tree to pick courses from.
    case curricula
    /// Editing one curriculum, or "All your courses" (`CurriculaList.allKey`).
    case curriculum(String)
}

@MainActor
@Observable
final class AppModel {
    let api: APIClient
    let session: SessionStore

    /// Today's recall, the streak and the recall session. Shared, so every tab shows the same streak.
    let today: TodayModel

    /// The curricula and the courses being picked. Shared, so a pick isn't lost when its screen goes away.
    let curricula: CurriculaModel

    var tab: AppTab = .today { didSet { if tab != oldValue { moved() } } }
    var path: [Route] = [] { didSet { if path != oldValue { moved() } } }
    /// Goes up whenever the learner goes to another screen. Something slow compares it with the value it started
    /// from, so it never pulls them back to a screen they have left.
    private(set) var place = 0
    private var recallTaps = 0
    /// The track the library opens on, as `#/library?track=` does on the web.
    var libraryTrack = ""

    private var config: AppConfig?
    private var catalog: Catalog?

    init(api: APIClient = APIClient(baseURL: AppModel.baseURL)) {
        self.api = api
        today = TodayModel(api: api)
        curricula = CurriculaModel(api: api)
        session = SessionStore(storage: KeychainSessionStorage(), service: WorkerAuthService(api: api))
        curricula.onChange = { [weak today] in today?.refresh() }
        api.token = { [weak self] in self?.session.token }
        api.onUnauthorized = { [weak self] in self?.signOut() }
    }

    /// The Worker to talk to. Debug builds can point at a local `wrangler dev` with CS_API_BASE_URL.
    private nonisolated static var baseURL: URL {
        #if DEBUG
        if let override = ProcessInfo.processInfo.environment["CS_API_BASE_URL"], let url = URL(string: override) { return url }
        #endif
        let configured = Bundle.main.object(forInfoDictionaryKey: "CSAPIBaseURL") as? String
        return URL(string: configured ?? "") ?? URL(string: "https://coursesmash.app")!
    }

    func show(_ tab: AppTab, track: String = "") {
        libraryTrack = track
        path = []
        self.tab = tab
    }

    func open(_ route: Route) {
        path.append(route)
    }

    func signOut() {
        session.signOut()
        path = []
        tab = .today
        catalog = nil
        today.reset()
        curricula.reset()
    }

    private func moved() {
        place += 1
        today.abandonStart()
        curricula.leavePicker()
    }

    /// A tap on "Recall now" or "Carry on": which one it was, and the screen it was on.
    struct RecallTap: Equatable {
        fileprivate let number: Int
        fileprivate let place: Int
    }

    /// Call it at the tap, before anything slow such as saving the pick. The newest tap wins, so a session an earlier
    /// one asked for no longer opens.
    func tapRecall() -> RecallTap {
        recallTaps += 1
        today.abandonStart()
        return RecallTap(number: recallTaps, place: place)
    }

    /// Starts a recall session on a curriculum, on picked courses, or carries on with an unfinished one. It closes to
    /// the curricula, wherever it was started. Returns the error when there is nothing to ask, and nil when the session
    /// opened, or the learner has gone somewhere else or asked for another one since `tap`.
    func openRecall(_ target: RecallTarget, for tap: RecallTap) async -> APIError? {
        guard tap == RecallTap(number: recallTaps, place: place) else { return nil }
        switch await today.start("/api/recall/session", body: target, origin: .curricula) {
        case .opened:
            curricula.leavePicker()
            if path.last != .curricula { path.append(.curricula) }
            return nil
        case .dropped: return nil
        case let .failed(error): return error
        }
    }

    /// Starter ideas and the building picker's choices. Fetched once.
    func loadConfig() async throws -> AppConfig {
        if let config { return config }
        let loaded: AppConfig = try await api.get("/api/app")
        config = loaded
        return loaded
    }

    /// The library. Fetched once per sign-in, as the web app does per page load.
    func loadCatalog() async throws -> Catalog {
        if let catalog { return catalog }
        let loaded: Catalog = try await api.get("/api/catalog")
        catalog = loaded
        return loaded
    }
}
