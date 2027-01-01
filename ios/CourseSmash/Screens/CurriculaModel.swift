import SwiftUI

/// What a recall session is over: a saved curriculum, courses just picked, or one already started.
struct RecallTarget: Encodable {
    var curriculumId: String?
    var courseIds: [String]?
    var session: String?

    private enum CodingKeys: String, CodingKey { case curriculumId = "curriculum_id", courseIds = "course_ids", session }
}

/// A checkbox. Mixed is a topic with some of its courses ticked.
enum Ticks { case off, mixed, on }

/// A choice being made in the picker, before it is saved.
struct CurriculumDraft: Equatable {
    var picked: Set<String> = []
    var name = ""
    var daily = false
    /// The curriculum this changes. Set by the first save of a new one, so trying again after an error changes that
    /// curriculum instead of adding another.
    var id: String?
    /// What the server has, as far as this draft knows: only what differs from it is a change.
    var savedPicked: Set<String> = []
    var savedName = ""
    var savedDaily = false
    /// What a save that failed had sent. It may have been stored before the answer was lost, so nobody knows what the
    /// server has: the next save sends these again, even when they are back to what they were.
    private(set) var unsureName = false
    private(set) var unsureDaily = false
    private(set) var unsureCourses: Set<String> = []

    init() {}

    init(_ entry: CurriculaList.Entry) {
        picked = Set(entry.courseIds)
        name = entry.name ?? ""
        daily = entry.daily
        id = entry.id
        markSaved()
    }

    /// How much of a topic is picked: nothing, some of its courses or all of them.
    func ticks(_ courses: [String]) -> Ticks {
        let on = courses.filter(picked.contains).count
        return on == 0 ? .off : on == courses.count ? .on : .mixed
    }

    /// A tap on a topic's box. A mixed box ticks the rest, as a mixed checkbox does on the web.
    mutating func toggle(_ courses: [String]) {
        if ticks(courses) == .on { picked.subtract(courses) } else { picked.formUnion(courses) }
    }

    var nameToSend: Bool { name != savedName || unsureName }
    var dailyToSend: Bool { daily != savedDaily || unsureDaily }
    /// The courses put in or taken out.
    var coursesToSend: Set<String> { picked.symmetricDifference(savedPicked).union(unsureCourses) }
    var changed: Bool { nameToSend || dailyToSend || !coursesToSend.isEmpty }

    /// Takes in what the server has now and keeps what was changed here. So a course that joined "All your courses"
    /// since isn't a course taken out, and a choice made on another screen isn't undone.
    mutating func follow(_ entry: CurriculaList.Entry) {
        let now = Set(entry.courseIds)
        let theirs = now.symmetricDifference(savedPicked).subtracting(unsureCourses)
        picked = picked.subtracting(theirs).union(theirs.intersection(now))
        if !nameToSend { name = entry.name ?? "" }
        if !dailyToSend { daily = entry.daily }
        savedPicked = now
        savedName = entry.name ?? ""
        savedDaily = entry.daily
    }

    mutating func markSaved() {
        savedPicked = picked
        savedName = name
        savedDaily = daily
        unsureName = false
        unsureDaily = false
        unsureCourses = []
    }

    /// `sent` was sent and the save failed.
    mutating func markUnsure(_ sent: CurriculumDraft) {
        unsureName = sent.nameToSend
        unsureDaily = sent.dailyToSend
        unsureCourses = sent.coursesToSend
    }

    /// Daily recall now draws from the curriculum with this id, or from "All your courses". That is newer than the box in
    /// a draft that has a curriculum behind it, so the box follows and a later save can't take daily recall back.
    mutating func follow(source: String?) {
        guard let id else { return }
        daily = id == source
        savedDaily = daily
        unsureDaily = false
    }

    /// A course that has been deleted can't stay picked.
    mutating func keep(only courses: Set<String>) {
        picked.formIntersection(courses)
        unsureCourses.formIntersection(courses)
    }
}

/// The curricula, what daily recall draws from, and the choices being made in the picker.
/// It lives as long as the sign-in, so a pick outlasts its screen: a reload, a change of tab or a recall session.
@MainActor
@Observable
final class CurriculaModel {
    /// The longest name the server takes, in the units it counts.
    static let nameLimit = 60

    private let api: APIClient
    /// Called when a change has been sent, which can move what daily recall draws from. Today reads itself again.
    var onChange: @MainActor () -> Void = {}
    private(set) var list: CurriculaList?
    /// The last read failed. With a list on screen, it is the one from before.
    private(set) var loadError: String?
    /// Reads a message out. The unit tests listen in.
    var announce: @MainActor (String) -> Void = { UIAccessibility.post(notification: .announcement, argument: $0) }
    /// Saving, deleting or choosing. The controls wait for it.
    private(set) var working = false
    /// Something in the list went wrong, such as a recall that has nothing to ask yet.
    var listError: APIError?
    /// The same, under the picker.
    var pickError: APIError?

    /// The new curriculum being picked under the list.
    private var fresh = CurriculumDraft()
    /// Changes to saved ones that haven't been saved, by `CurriculaList.Entry.key`.
    private var edits: [String: CurriculumDraft] = [:]
    /// Goes up with every change stored, so a list read before it can't replace a newer one.
    private var version = 0
    /// Goes up on sign-out, after which nothing from the old account is kept.
    private var account = 0
    /// Goes up whenever the learner goes to another screen (`leavePicker`).
    private var visit = 0
    /// Numbers the reads, so one that is overtaken by a later one doesn't replace it.
    private var reads = 0
    private var shownRead = 0

    init(api: APIClient) {
        self.api = api
    }

    func reset() {
        account += 1
        version += 1
        list = nil
        loadError = nil
        working = false
        fresh = CurriculumDraft()
        edits = [:]
        clearErrors()
    }

    func clearErrors() {
        listError = nil
        pickError = nil
    }

    // MARK: Drafts

    /// The draft for one entry, or for a new curriculum when `key` is nil. Untouched, it follows the list.
    func draft(_ key: String?) -> CurriculumDraft {
        guard let key else { return fresh }
        return edits[key] ?? list?.entry(key).map(CurriculumDraft.init) ?? CurriculumDraft()
    }

    func change(_ key: String?, _ edit: (inout CurriculumDraft) -> Void) {
        var draft = draft(key)
        edit(&draft)
        while draft.name.utf16.count > Self.nameLimit { draft.name.removeLast() }
        pickError = nil
        if let key { edits[key] = draft.changed ? draft : nil } else { fresh = draft }
    }

    func dropEdit(_ key: String) {
        edits[key] = nil
    }

    // MARK: Reading

    func load() async {
        let version = version
        reads += 1
        let read = reads
        do {
            let loaded: CurriculaList = try await api.get("/api/curricula")
            guard version == self.version, read > shownRead else { return }
            shownRead = read
            show(loaded)
        } catch is CancellationError {
        } catch {
            guard version == self.version, read > shownRead else { return }
            loadError = message(of: error)
            // Every time, as the message may already be on screen from the time before.
            if let staleMessage { announce(staleMessage) }
        }
    }

    /// Shown over a list that couldn't be read again.
    var staleMessage: String? {
        guard list != nil, let loadError else { return nil }
        return "This list may be out of date. \(loadError)"
    }

    /// "Try again" after a read that failed.
    func retry() async {
        loadError = nil
        await load()
    }

    /// Shows a list and brings the drafts in line with it: a course that is gone can't stay picked.
    private func show(_ loaded: CurriculaList) {
        list = loaded
        loadError = nil
        let courses = Set(loaded.everyCourse.map(\.id))
        if let id = fresh.id {
            if let entry = loaded.entry(id) {
                fresh.follow(entry)
            } else {
                // Deleted somewhere else, so saving again makes a new one.
                fresh.id = nil
                fresh.savedDaily = false
            }
        }
        fresh.keep(only: courses)
        for (key, var draft) in edits {
            guard let entry = loaded.entry(key) else { edits[key] = nil; continue }
            draft.follow(entry)
            draft.keep(only: courses)
            edits[key] = draft.changed ? draft : nil
        }
    }

    // MARK: Changing

    /// Makes an entry what daily recall draws from. Returns the new source's label.
    func choose(_ entry: CurriculaList.Entry) async -> String? {
        guard !working else { return nil }
        struct Body: Encodable {
            let source: String?
            enum CodingKeys: String, CodingKey { case source = "recall_source" }
            func encode(to encoder: Encoder) throws {
                // An explicit null is "All your courses". Left out, it would change nothing.
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(source, forKey: .source)
            }
        }
        listError = nil
        do {
            return try await work {
                let account = account
                let _: LearnerSettings = try await api.send("PUT", "/api/settings", body: Body(source: entry.id))
                if account == self.account { follow(source: entry.id) }
                return try await api.get("/api/curricula")
            }?.source.label
        } catch {
            listError = error as? APIError ?? .generic
            return nil
        }
    }

    /// The newest choice of what daily recall draws from wins over the ones in drafts.
    private func follow(source: String?) {
        fresh.follow(source: source)
        for (key, var draft) in edits {
            draft.follow(source: source)
            edits[key] = draft.changed ? draft : nil
        }
    }

    /// Stores a draft: a new curriculum, a changed one, or the courses in "All your courses". Returns the curriculum's
    /// id, which "All your courses" doesn't have. Throws what the server refused, and the draft stays as it was.
    @discardableResult
    func save(_ key: String?) async throws -> String? {
        let draft = draft(key)
        let account = account
        let visit = visit
        if key == CurriculaList.allKey {
            struct Body: Encodable {
                let courses: [String: Bool]
                enum CodingKeys: String, CodingKey { case courses = "recall_courses" }
            }
            let body = Body(courses: Dictionary(uniqueKeysWithValues: draft.coursesToSend.map { ($0, draft.picked.contains($0)) }))
            _ = try await work {
                let list: CurriculaList = try await noting(draft, key) {
                    let _: LearnerSettings = try await api.send("PUT", "/api/settings", body: body)
                    return try await api.get("/api/curricula")
                }
                if account == self.account { edits[CurriculaList.allKey] = nil }
                return list
            }
            return nil
        }
        struct Body: Encodable {
            let name: String?
            let courseIds: [String]?
            let daily: Bool?
            enum CodingKeys: String, CodingKey { case name, courseIds = "course_ids", daily }
        }
        // A saved one is sent only what changed here, and the server keeps the rest. So a new name can't undo a change
        // to the courses made somewhere else. With nothing changed it still says whether the curriculum is there.
        let new = draft.id == nil
        let body = Body(name: new || draft.nameToSend ? draft.name : nil,
                        courseIds: new || !draft.coursesToSend.isEmpty ? draft.picked.sorted() : nil,
                        daily: draft.dailyToSend ? draft.daily : nil)
        var id = draft.id
        _ = try await work {
            let saved: SavedCurriculum = try await noting(draft, key) {
                try await api.send(new ? "POST" : "PUT", draft.id.map { "/api/curricula/\($0)" } ?? "/api/curricula", body: body)
            }
            id = saved.id
            guard account == self.account else { return saved.list }
            if let key {
                edits[key] = nil
            } else if visit == self.visit {
                fresh.id = saved.id
                fresh.markSaved()
            } else {
                // The learner left while it was saving, so it is done with.
                startOver()
            }
            // Ticked or unticked, it is the newest choice. The answer says what recall draws from now.
            if body.daily != nil { follow(source: saved.list.source.id) }
            return saved.list
        }
        return id
    }

    /// Sends a draft. If that fails, the draft remembers what it had sent, unless it has been given up meanwhile.
    private func noting<T>(_ sent: CurriculumDraft, _ key: String?, _ send: () async throws -> T) async throws -> T {
        let account = account
        do {
            return try await send()
        } catch {
            if account == self.account {
                if let key { edits[key]?.markUnsure(sent) } else if sent.id != nil, fresh.id == sent.id { fresh.markUnsure(sent) }
            }
            throw error
        }
    }

    /// The new curriculum is stored and done with, so the picker starts over.
    func startOver() {
        fresh = CurriculumDraft()
    }

    /// The learner went to another screen. A new curriculum that was stored on the way to a recall is in the list, so the
    /// next pick is another one. A pick that wasn't stored stays.
    func leavePicker() {
        visit += 1
        if fresh.id != nil { startOver() }
    }

    func delete(_ id: String) async throws {
        _ = try await work {
            try await api.send("DELETE", "/api/curricula/\(id)")
        }
    }

    /// Runs one change at a time and shows the list it ends with. Nil when the learner signed out meanwhile.
    private func work(_ change: () async throws -> CurriculaList) async throws -> CurriculaList? {
        guard !working else { throw APIError(message: "Still saving. Try again in a moment.") }
        let account = account
        working = true
        defer {
            if account == self.account {
                working = false
                // After an error too: the first of two requests may have gone through.
                onChange()
            }
        }
        let loaded = try await change()
        guard account == self.account else { return nil }
        version += 1
        show(loaded)
        return loaded
    }
}
