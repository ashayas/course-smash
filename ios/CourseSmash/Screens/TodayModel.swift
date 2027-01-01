import SwiftUI

/// Today: the streak, today's recall set and the session that answers it.
/// One of these lives for the whole sign-in, so every tab shows the same streak.
/// It also runs a session over one course or a curriculum, on the same session screen.
@MainActor
@Observable
final class TodayModel {
    enum Stage { case question, result, done }
    /// Where a session that isn't today's was started, which is where it closes to.
    enum Origin { case course, curricula }
    enum StartOutcome {
        case opened
        /// The learner has left the screen it was started from, so nothing opens.
        case dropped
        case failed(APIError)
    }

    private let api: APIClient
    private(set) var today: Today?
    private(set) var loadError: String?

    /// A session covers the whole screen. It starts when the first answer is sent from Today, with "5 more recall",
    /// or with "Recall" on a course or a curriculum.
    private(set) var inSession = false
    /// The set of a session over a course or a curriculum while one is on screen. Today's own set stays in `today`.
    private(set) var sideRecall: Recall?
    private(set) var origin: Origin = .course
    /// The streak from the last response, for such a session started before Today has loaded.
    private var latestStreak: Streak?
    /// Goes up whenever a session closes or one over a course or a curriculum starts. A request sent in an earlier generation
    /// is answered too late to change what is on screen, so its response is dropped.
    private var generation = 0
    /// Goes up when a request that changes recall has been answered, and when its source changes. A read asked for before
    /// that may hold what was there before, so it is asked for again rather than shown.
    private var version = 0
    /// Goes up on sign-out, after which nothing asked for by the old account is shown.
    private var account = 0
    /// Numbers the reads, so one that is overtaken by a later one doesn't replace it.
    private var reads = 0
    private var shownRead = 0
    private(set) var stage: Stage = .question
    /// The question on screen. During a verdict this is the one just answered, not the next one.
    private(set) var question: RecallQuestion?
    private(set) var answer: RecallAnswer?
    private(set) var checking = false
    /// Skipping, adding questions, or bringing recall back for the day.
    private(set) var working = false
    /// A session has been asked for, or questions to open one with, and hasn't opened yet.
    private var starting = false
    private(set) var error: String?
    var selected: Int?
    var shortAnswer = ""

    init(api: APIClient) {
        self.api = api
    }

    var streak: Streak? { today?.streak ?? latestStreak }
    /// The set the session is answering: a course's or a curriculum's, or today's.
    var recall: Recall? { sideRecall ?? today?.recall }
    /// True while the session isn't today's. It closes back to where it was started, its `origin`.
    var inSideSession: Bool { sideRecall != nil }

    /// True once the learner has picked an option or written something, which is when "Check" shows.
    var canCheck: Bool {
        guard let question else { return false }
        return question.options != nil ? selected != nil : !shortAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func reset() {
        account += 1
        generation += 1
        checking = false
        working = false
        starting = false
        today = nil
        loadError = nil
        inSession = false
        sideRecall = nil
        latestStreak = nil
        stage = .question
        question = nil
        answer = nil
        error = nil
        selected = nil
        shortAnswer = ""
    }

    func load() async {
        let account = account
        while true {
            let asked = version
            reads += 1
            let read = reads
            do {
                let loaded: Today = try await api.get("/api/today")
                guard account == self.account else { return }
                guard asked == version else { continue }
                guard read > shownRead else { return }
                shownRead = read
                today = loaded
                loadError = nil
                // A session keeps the question it is on. Today always shows the next one.
                if !inSession { show(loaded.recall.question) }
            } catch is CancellationError {
            } catch {
                if account == self.account, today == nil { loadError = message(of: error) }
            }
            return
        }
    }

    /// Recall changed on the Worker, such as what it draws from. Reads on their way are out of date, so it is read again.
    func refresh() {
        version += 1
        Task { await load() }
    }

    /// Sends the answer. From Today this is what opens the session.
    func check() {
        guard let question, !checking else { return }
        let response: String
        if question.options != nil {
            guard let selected else { error = "Pick one of the options."; return }
            response = String(selected)
        } else {
            guard canCheck else { error = "Write an answer first."; return }
            response = shortAnswer
        }
        inSession = true
        checking = true
        error = nil
        let sent = generation
        let account = account
        Task {
            do {
                struct Body: Encodable { let response: String }
                let answer: RecallAnswer = try await api.send("POST", "/api/recall/\(question.id)/answer", body: Body(response: response))
                guard sent == generation else { return lateResponse(account) }
                version += 1
                apply(answer.streak, answer.recall)
                self.answer = answer
                stage = .result
            } catch {
                guard sent == generation else { return lateResponse(account) }
                version += 1
                self.error = message(of: error)
            }
            checking = false
        }
    }

    /// After a verdict: the next question, or the finished screen.
    func next() {
        answer = nil
        advance()
    }

    /// Leaves the question unanswered. Its subtopic stays due.
    func skipQuestion() {
        guard let question else { return }
        act("/api/recall/\(question.id)/skip") { self.advance() }
    }

    /// "5 more questions" and "5 more recall": adds to the set and carries on in the session,
    /// opening one when the button was on Today, unless the learner leaves first (`abandonStart`). A session over a course or a curriculum sends its id, so the questions come from there.
    func more() {
        struct Body: Encodable { let session: String }
        let session = sideRecall?.session
        act("/api/recall/more", body: session.map { Body(session: $0) }, opens: !inSession) {
            if self.recall?.question != nil { self.inSession = true }
            self.advance()
        }
    }

    /// "Skip for today" hides recall for the day. `false` brings it back.
    func skipDay(_ skipped: Bool) {
        struct Body: Encodable { let skipped: Bool }
        act("/api/recall/skip-day", body: Body(skipped: skipped)) { self.advance() }
    }

    /// "Recall" on a course or its library page: starts a session on that course, or carries on with today's open one,
    /// and opens it over the whole screen. Returns the reason when there is nothing to ask, for the page to show.
    func startCourse(_ id: String) async -> String? {
        if case let .failed(error) = await start("/api/courses/\(id)/recall", body: nil, origin: .course) { return error.message }
        return nil
    }

    /// Asks for a session and opens it over the whole screen, unless the learner leaves first (`abandonStart`).
    /// It takes over from anything still on its way, such as another start or "Skip for today", so a tap is never ignored.
    func start(_ path: String, body: RecallTarget?, origin: Origin) async -> StartOutcome {
        guard !inSession else { return .dropped }
        generation += 1
        let sent = generation
        let account = account
        working = true
        starting = true
        defer { if sent == generation { working = false; starting = false } }
        do {
            let state: RecallState
            if let body { state = try await api.send("POST", path, body: body) } else { state = try await api.send("POST", path) }
            guard sent == generation else { lateResponse(account); return .dropped }
            version += 1
            // Open now, so what the caller does to the path next doesn't count as leaving.
            starting = false
            self.origin = origin
            sideRecall = state.recall
            latestStreak = state.streak
            today?.streak = state.streak
            answer = nil
            error = nil
            if let first = state.recall.question {
                show(first, fresh: true)
                stage = .question
            } else {
                question = nil
                stage = .done
            }
            inSession = true
            return .opened
        } catch is CancellationError {
            return .dropped
        } catch {
            guard sent == generation else { lateResponse(account); return .dropped }
            version += 1
            return .failed(error as? APIError ?? .generic)
        }
    }

    /// The learner went to another screen. A session still on its way there doesn't open over it.
    func abandonStart() {
        guard starting else { return }
        generation += 1
        starting = false
        working = false
    }

    /// Back to Today, or to where the session was started from. Answers so far are kept.
    func close() {
        // Anything still on its way belongs to the session being closed.
        generation += 1
        checking = false
        working = false
        sideRecall = nil
        inSession = false
        answer = nil
        error = nil
        stage = .question
        show(recall?.question, fresh: true)
        Task { await load() }
    }

    private func advance() {
        if let next = recall?.question {
            show(next, fresh: true)
            stage = .question
        } else {
            question = nil
            if inSession {
                stage = .done
                UIAccessibility.post(notification: .announcement, argument: "Recall done.")
                // The course to continue may have moved on while recall was answered.
                Task { await load() }
            }
        }
    }

    private func show(_ next: RecallQuestion?, fresh: Bool = false) {
        guard fresh || next?.id != question?.id else { return }
        question = next
        selected = nil
        shortAnswer = ""
    }

    private func apply(_ streak: Streak, _ recall: Recall) {
        today?.streak = streak
        latestStreak = streak
        // A side session's answers come back with that session's set, which only matters while it is open.
        // Today's set is read again when it closes.
        if inSideSession {
            sideRecall = recall
        } else if recall.isDay {
            today?.recall = recall
        }
    }

    /// A response to a session that has since closed. What it changed on the Worker is read again rather than shown,
    /// so another session's question never lands on Today's card.
    private func lateResponse(_ account: Int) {
        if account == self.account { refresh() }
    }

    private func act(_ path: String, body: (any Encodable)? = nil, opens: Bool = false, then: @escaping () -> Void) {
        guard !working else { return }
        working = true
        starting = opens
        error = nil
        let sent = generation
        let account = account
        Task {
            do {
                let state: RecallState
                if let body { state = try await api.send("POST", path, body: body) } else { state = try await api.send("POST", path) }
                guard sent == generation else { return lateResponse(account) }
                version += 1
                apply(state.streak, state.recall)
                then()
            } catch {
                guard sent == generation else { return lateResponse(account) }
                version += 1
                self.error = message(of: error)
            }
            working = false
            starting = false
        }
    }
}
