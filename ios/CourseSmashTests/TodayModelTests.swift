import XCTest
@testable import CourseSmash

/// Today when responses are slow: a late one never brings back an old question or account, or opens over another screen.
@MainActor
final class TodayModelTests: XCTestCase {
    private var server: StubServer!
    private var app: AppModel!
    private var today: TodayModel { app.today }

    override func setUp() async throws {
        server = StubServer()
        app = AppModel(api: server.api)
    }

    private func show(_ question: String?) async throws {
        let load = Task { await today.load() }
        try await server.call("GET", "/api/today").reply(Reply.today(question))
        await load.value
        XCTAssertEqual(today.question?.id, question)
    }

    // MARK: Another account

    func testAReadFromBeforeSignOutIsDropped() async throws {
        let load = Task { await today.load() }
        let old = try await server.call("GET", "/api/today")
        app.signOut()
        old.reply(Reply.today("old"))
        await load.value
        XCTAssertNil(today.today)
        XCTAssertNil(today.question)
        XCTAssertEqual(server.unanswered, [], "The old account's read was asked for again")
    }

    func testAFailedReadFromBeforeSignOutIsDropped() async throws {
        let load = Task { await today.load() }
        let old = try await server.call("GET", "/api/today")
        app.signOut()
        old.drop()
        await load.value
        XCTAssertNil(today.loadError)
    }

    func testAnAnswerFromBeforeSignOutReadsNothing() async throws {
        try await show("q1")
        today.selected = 0
        today.check()
        let answer = try await server.call("POST", "/api/recall/q1/answer")
        app.signOut()
        answer.reply(Reply.answer(next: "q2"))
        try await settle()
        XCTAssertNil(today.question)
        XCTAssertNil(today.streak)
        XCTAssertEqual(server.unanswered, [])
    }

    // MARK: Reads that are out of date

    /// Starts a read, runs a change that finishes first, then lets the read land with what was there before.
    private func staleRead(_ change: () async throws -> Void, then fresh: [String: Any]) async throws {
        let load = Task { await today.load() }
        let stale = try await server.call("GET", "/api/today")
        try await change()
        stale.reply(Reply.today("q1", streak: 1))
        try await server.call("GET", "/api/today").reply(fresh)
        await load.value
    }

    func testAReadFromBeforeAnAnswerIsAskedForAgain() async throws {
        try await show("q1")
        try await staleRead({
            today.selected = 0
            today.check()
            try await server.call("POST", "/api/recall/q1/answer").reply(Reply.answer(next: "q2"))
            try await eventually("the verdict") { today.stage == .result }
        }, then: Reply.today("q2"))
        XCTAssertEqual(today.recall?.question?.id, "q2")
        XCTAssertEqual(today.streak?.current, 3)
        today.next()
        XCTAssertEqual(today.question?.id, "q2", "The question just answered came back")
    }

    func testAReadFromBeforeAFailedAnswerIsAskedForAgain() async throws {
        // The answer may have been stored before the connection went.
        try await show("q1")
        try await staleRead({
            today.selected = 0
            today.check()
            try await server.call("POST", "/api/recall/q1/answer").drop()
            try await eventually("the error") { today.error != nil }
        }, then: Reply.today("q2"))
        XCTAssertEqual(today.recall?.question?.id, "q2")
    }

    func testAReadFromBeforeASkipIsAskedForAgain() async throws {
        try await show("q1")
        try await staleRead({
            today.skipQuestion()
            try await server.call("POST", "/api/recall/q1/skip").reply(Reply.state("q2"))
            try await eventually("the skip") { today.question?.id == "q2" }
        }, then: Reply.today("q2"))
        XCTAssertEqual(today.question?.id, "q2")
    }

    func testAReadFromBeforeFiveMoreIsAskedForAgain() async throws {
        try await show(nil)
        let load = Task { await today.load() }
        let stale = try await server.call("GET", "/api/today")
        today.more()
        try await server.call("POST", "/api/recall/more").reply(Reply.state("q9"))
        try await eventually("the session") { today.inSession }
        stale.reply(Reply.today(nil))
        try await server.call("GET", "/api/today").reply(Reply.today("q9"))
        await load.value
        XCTAssertEqual(today.recall?.question?.id, "q9")
    }

    func testAReadFromBeforeASourceChangeIsAskedForAgain() async throws {
        let list = Task { await app.curricula.load() }
        try await server.call("GET", "/api/curricula").reply(Reply.curricula([Reply.entry("k", "Mine", ["a"])]))
        await list.value
        try await show("q1")
        let load = Task { await today.load() }
        let stale = try await server.call("GET", "/api/today")

        let entry = try XCTUnwrap(app.curricula.list?.entry("k"))
        let choose = Task { await app.curricula.choose(entry) }
        try await server.call("PUT", "/api/settings").reply(["daily_goal": 5, "short_answers": true, "time_zone": "UTC", "goals": [5]])
        try await server.call("GET", "/api/curricula").reply(Reply.curricula([Reply.entry("k", "Mine", ["a"], daily: true)]))
        _ = await choose.value

        stale.reply(Reply.today("q1"))
        // One for the change itself, and one for the read that was out of date.
        for _ in 0..<2 { try await server.call("GET", "/api/today").reply(Reply.today("k1", source: "Mine")) }
        await load.value
        XCTAssertEqual(today.recall?.source?.label, "Mine")
        XCTAssertEqual(today.question?.id, "k1")
    }

    func testAnOlderReadDoesNotReplaceANewerOne() async throws {
        let first = Task { await today.load() }
        let older = try await server.call("GET", "/api/today")
        let second = Task { await today.load() }
        try await server.call("GET", "/api/today").reply(Reply.today("new"))
        await second.value
        older.reply(Reply.today("old"))
        await first.value
        XCTAssertEqual(today.question?.id, "new")
    }

    // MARK: Leaving while something is on its way

    func testFiveMoreOpensTheSession() async throws {
        try await show(nil)
        today.more()
        try await server.call("POST", "/api/recall/more").reply(Reply.state("q9"))
        try await eventually("the session") { today.inSession }
        XCTAssertEqual(today.question?.id, "q9")
    }

    func testFiveMoreDoesNotOpenOverAnotherScreen() async throws {
        try await show(nil)
        today.more()
        let more = try await server.call("POST", "/api/recall/more")
        app.open(.curricula)
        XCTAssertFalse(today.working, "The buttons still wait for it")
        more.reply(Reply.state("q9"))
        // The questions were added, so Today reads them for when the learner is back.
        try await server.call("GET", "/api/today").reply(Reply.today("q9"))
        try await eventually("Today's new question") { today.question?.id == "q9" }
        XCTAssertFalse(today.inSession, "It opened over another screen")
    }

    func testRecallNowWorksWhileFiveMoreIsPending() async throws {
        try await show(nil)
        today.more()
        let more = try await server.call("POST", "/api/recall/more")
        app.open(.curricula)
        let start = Task { await app.openRecall(RecallTarget(curriculumId: "k"), for: app.tapRecall()) }
        let session = try await server.call("POST", "/api/recall/session")
        more.reply(Reply.state("q9"))
        try await settle()
        XCTAssertFalse(today.inSession)
        session.reply(Reply.state("k1", scope: "curriculum"))
        let error = await start.value
        XCTAssertNil(error)
        XCTAssertTrue(today.inSession)
        XCTAssertEqual(today.question?.id, "k1")
    }

    func testRecallNowWorksWhileSkipForTodayIsPending() async throws {
        try await show("q1")
        today.skipDay(true)
        let skip = try await server.call("POST", "/api/recall/skip-day")
        app.open(.curricula)
        let start = Task { await app.openRecall(RecallTarget(curriculumId: "k"), for: app.tapRecall()) }
        try await server.call("POST", "/api/recall/session").reply(Reply.state("k1", scope: "curriculum"))
        _ = await start.value
        XCTAssertEqual(today.question?.id, "k1")
        skip.reply(Reply.state(nil))
        try await settle()
        XCTAssertTrue(today.inSession)
        XCTAssertEqual(today.question?.id, "k1", "The late skip changed the session")
    }

    /// "Recall now" under a new pick saves first. Meanwhile the learner taps it on a saved row.
    func testAnOlderRecallNowDoesNotReplaceANewerOne() async throws {
        app.path = [.curricula]
        let older = app.tapRecall()
        let newer = app.tapRecall()
        let start = Task { await app.openRecall(RecallTarget(curriculumId: "row"), for: newer) }
        let session = try await server.call("POST", "/api/recall/session")
        // The save is done before the row's session has opened.
        let late = Task { await app.openRecall(RecallTarget(curriculumId: "pick"), for: older) }
        try await settle()
        XCTAssertFalse(server.unanswered.contains("POST /api/recall/session"), "The older one was still asked for")
        session.reply(Reply.state("row1", scope: "curriculum"))
        _ = await start.value
        XCTAssertEqual(today.question?.id, "row1")
        late.cancel()
    }

    /// The other way round: a row's session is on its way when "Recall now" is tapped under the pick, which still has to save.
    func testASessionOnItsWayDoesNotOpenAfterANewerTap() async throws {
        app.path = [.curricula]
        let row = Task { await app.openRecall(RecallTarget(curriculumId: "row"), for: app.tapRecall()) }
        let older = try await server.call("POST", "/api/recall/session")
        let newer = app.tapRecall()
        older.reply(Reply.state("row1", scope: "curriculum"))
        _ = await row.value
        XCTAssertFalse(today.inSession)
        let pick = Task { await app.openRecall(RecallTarget(curriculumId: "pick"), for: newer) }
        try await server.call("POST", "/api/recall/session").reply(Reply.state("pick1", scope: "curriculum"))
        _ = await pick.value
        XCTAssertEqual(today.question?.id, "pick1")
    }

    func testAStartDoesNotReplaceAnOpenSession() async throws {
        try await show("q1")
        today.selected = 0
        today.check()
        let error = await app.openRecall(RecallTarget(curriculumId: "k"), for: app.tapRecall())
        XCTAssertNil(error)
        XCTAssertEqual(server.unanswered.filter { $0.contains("session") }, [])
    }
}
