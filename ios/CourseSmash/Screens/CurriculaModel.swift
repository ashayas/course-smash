import SwiftUI

/// What a recall session is over: a saved curriculum, courses just picked, or one already started.
struct RecallTarget: Encodable {
    var curriculumId: String?
    var courseIds: [String]?
    var session: String?

    private enum CodingKeys: String, CodingKey { case curriculumId = "curriculum_id", courseIds = "course_ids", session }
}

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

    init() {}

    init(_ entry: CurriculaList.Entry) {
        picked = Set(entry.courseIds)
        name = entry.name ?? ""
        daily = entry.daily
        id = entry.id
        markSaved()
    }

    var changed: Bool { picked != savedPicked || name != savedName || daily != savedDaily }

    /// Takes in what the server has now and keeps what was changed here. So a course that joined "All your courses"
    /// since isn't a course taken out, and a choice made on another screen isn't undone.
    mutating func follow(_ entry: CurriculaList.Entry) {
        let now = Set(entry.courseIds)
        picked = picked.union(now.subtracting(savedPicked)).subtracting(savedPicked.subtracting(now))
        if name == savedName { name = entry.name ?? "" }
        if daily == savedDaily { daily = entry.daily }
        savedPicked = now
        savedName = entry.name ?? ""
        savedDaily = entry.daily
    }

    mutating func markSaved() {
        savedPicked = picked
        savedName = name
        savedDaily = daily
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
    private(set) var list: CurriculaList?
    private(set) var loadError: String?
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
        do {
            let loaded: CurriculaList = try await api.get("/api/curricula")
            guard version == self.version else { return }
            // One that was saved on the way to a recall and not touched since is in the list, so the picker starts over.
            if fresh.id != nil, !fresh.changed { fresh = CurriculumDraft() }
            show(loaded)
        } catch is CancellationError {
        } catch {
            if list == nil { loadError = message(of: error) }
        }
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
        fresh.picked.formIntersection(courses)
        for (key, var draft) in edits {
            guard let entry = loaded.entry(key) else { edits[key] = nil; continue }
            draft.follow(entry)
            draft.picked.formIntersection(courses)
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
                let _: LearnerSettings = try await api.send("PUT", "/api/settings", body: Body(source: entry.id))
                return try await api.get("/api/curricula")
            }?.source.label
        } catch {
            listError = error as? APIError ?? .generic
            return nil
        }
    }

    /// Stores a draft: a new curriculum, a changed one, or the courses in "All your courses". Returns the curriculum's
    /// id, which "All your courses" doesn't have. Throws what the server refused, and the draft stays as it was.
    @discardableResult
    func save(_ key: String?) async throws -> String? {
        let draft = draft(key)
        if key == CurriculaList.allKey {
            struct Body: Encodable {
                let courses: [String: Bool]
                enum CodingKeys: String, CodingKey { case courses = "recall_courses" }
            }
            let changed = draft.picked.symmetricDifference(draft.savedPicked)
            let body = Body(courses: Dictionary(uniqueKeysWithValues: changed.map { ($0, draft.picked.contains($0)) }))
            _ = try await work {
                let _: LearnerSettings = try await api.send("PUT", "/api/settings", body: body)
                let list: CurriculaList = try await api.get("/api/curricula")
                edits[CurriculaList.allKey] = nil
                return list
            }
            return nil
        }
        struct Body: Encodable {
            let name: String
            let courseIds: [String]
            /// Only when it changed, so saving here can't undo a choice made somewhere else.
            let daily: Bool?
            enum CodingKeys: String, CodingKey { case name, courseIds = "course_ids", daily }
        }
        let body = Body(name: draft.name, courseIds: draft.picked.sorted(), daily: draft.daily == draft.savedDaily ? nil : draft.daily)
        var id = draft.id
        let account = account
        _ = try await work {
            let saved: SavedCurriculum = try await api.send(draft.id == nil ? "POST" : "PUT", draft.id.map { "/api/curricula/\($0)" } ?? "/api/curricula", body: body)
            id = saved.id
            if let key {
                edits[key] = nil
            } else if account == self.account {
                fresh.id = saved.id
                fresh.markSaved()
            }
            return saved.list
        }
        return id
    }

    /// The new curriculum is stored and done with, so the picker starts over.
    func startOver() {
        fresh = CurriculumDraft()
    }

    func delete(_ id: String) async throws {
        _ = try await work {
            let list: CurriculaList = try await api.send("DELETE", "/api/curricula/\(id)")
            edits[id] = nil
            return list
        }
    }

    /// Runs one change at a time and shows the list it ends with. Nil when the learner signed out meanwhile.
    private func work(_ change: () async throws -> CurriculaList) async throws -> CurriculaList? {
        guard !working else { throw APIError(message: "Still saving. Try again in a moment.") }
        let account = account
        working = true
        defer { if account == self.account { working = false } }
        let loaded = try await change()
        guard account == self.account else { return nil }
        version += 1
        show(loaded)
        return loaded
    }
}
