import XCTest
@testable import CourseSmash

/// The curricula and the picker: what a save sends, how long a pick lasts, a refresh that fails, and a topic's box.
@MainActor
final class CurriculaModelTests: XCTestCase {
    private var server: StubServer!
    private var app: AppModel!
    private var model: CurriculaModel { app.curricula }

    override func setUp() async throws {
        server = StubServer()
        app = AppModel(api: server.api)
        app.tab = .you
        app.path = [.curricula]
    }

    private func load(_ saved: [[String: Any]] = []) async throws {
        let load = Task { await model.load() }
        try await server.call("GET", "/api/curricula").reply(Reply.curricula(saved))
        await load.value
    }

    /// Saves a draft and returns what was sent.
    private func save(_ key: String?, _ method: String, _ path: String, answer: [String: Any]) async throws -> [String: Any] {
        let save = Task { try await model.save(key) }
        let call = try await server.call(method, path)
        call.reply(answer)
        _ = try await save.value
        return try XCTUnwrap(call.body)
    }

    // MARK: What a save sends

    func testANewNameSendsOnlyTheName() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        model.change("k") { $0.name = "Yours" }
        // Another device has added a course since.
        let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Yours", ["a", "b"])]))
        XCTAssertEqual(body as NSDictionary, ["name": "Yours"])
        XCTAssertEqual(model.draft("k").picked, ["a", "b"])
    }

    func testNewCoursesSendTheWholeListAndNoName() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        model.change("k") { $0.picked.insert("c") }
        let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Mine", ["a", "c"])]))
        XCTAssertEqual(body as NSDictionary, ["course_ids": ["a", "c"]])
    }

    func testAClearedNameIsSent() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        model.change("k") { $0.name = "" }
        let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", nil, ["a"])]))
        XCTAssertEqual(body as NSDictionary, ["name": ""])
    }

    func testDailyIsSentAlone() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        model.change("k") { $0.daily = true }
        let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Mine", ["a"], daily: true)]))
        XCTAssertEqual(body as NSDictionary, ["daily": true])
    }

    func testSavingWithNothingChangedSendsNothingAndTakesInTheList() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Renamed", ["b"])]))
        XCTAssertEqual(body.count, 0)
        XCTAssertEqual(model.list?.entry("k")?.name, "Renamed")
    }

    func testANewCurriculumSendsEverything() async throws {
        try await load()
        model.change(nil) { $0.picked = ["b", "a"] }
        let body = try await save(nil, "POST", "/api/curricula", answer: Reply.saved("k", [Reply.entry("k", nil, ["a", "b"])]))
        XCTAssertEqual(body as NSDictionary, ["name": "", "course_ids": ["a", "b"]])
    }

    // MARK: After a save that failed

    /// Sends a save whose answer never comes back.
    private func loseSave(_ key: String?, _ path: String) async throws {
        let save = Task { try await model.save(key) }
        try await server.call("PUT", path).drop()
        do {
            _ = try await save.value
            XCTFail("The save didn't fail")
        } catch {}
    }

    func testTheOldNameIsSentAgainAfterALostSave() async throws {
        try await load([Reply.entry("k", "Old", ["a"])])
        model.change("k") { $0.name = "New" }
        try await loseSave("k", "/api/curricula/k")
        model.change("k") { $0.name = "Old" }
        let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Old", ["a"])]))
        XCTAssertEqual(body as NSDictionary, ["name": "Old"])
        // That one went through, so there is nothing left to send.
        let again = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Old", ["a"])]))
        XCTAssertEqual(again.count, 0)
    }

    func testEveryFieldOfALostSaveIsSentAgain() async throws {
        try await load([Reply.entry("k", "Old", ["a"])])
        model.change("k") { $0.name = "New"; $0.picked = ["a", "b"]; $0.daily = true }
        try await loseSave("k", "/api/curricula/k")
        model.change("k") { $0.name = "Old"; $0.picked = ["a"]; $0.daily = false }
        // A second loss doesn't forget the first.
        try await loseSave("k", "/api/curricula/k")
        let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Old", ["a"])]))
        XCTAssertEqual(body as NSDictionary, ["name": "Old", "course_ids": ["a"], "daily": false])
    }

    func testAReadAfterALostSaveDoesNotUndoWhatWasPutBack() async throws {
        try await load([Reply.entry("k", "Old", ["a"])])
        model.change("k") { $0.name = "New"; $0.picked = ["a", "b"] }
        try await loseSave("k", "/api/curricula/k")
        model.change("k") { $0.name = "Old"; $0.picked = ["a"] }
        // The save had gone through, and another device has added c.
        try await load([Reply.entry("k", "New", ["a", "b", "c"])])
        XCTAssertEqual(model.draft("k").name, "Old")
        XCTAssertEqual(model.draft("k").picked, ["a", "c"])
        let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Old", ["a", "c"])]))
        XCTAssertEqual(body as NSDictionary, ["name": "Old", "course_ids": ["a", "c"]])
    }

    func testALostSaveFromTheNewPickerIsSentAgain() async throws {
        try await saveOnTheWayToARecall()
        model.change(nil) { $0.name = "Better" }
        try await loseSave(nil, "/api/curricula/k")
        model.change(nil) { $0.name = "First" }
        let body = try await save(nil, "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "First", ["a"])]))
        XCTAssertEqual(body as NSDictionary, ["name": "First"])
    }

    func testACourseOfAllYourCoursesIsSentAgainAfterALostSave() async throws {
        try await load()
        let all = CurriculaList.allKey
        model.change(all) { $0.picked.remove("b") }
        try await loseSave(all, "/api/settings")
        model.change(all) { $0.picked.insert("b") }
        let save = Task { try await model.save(all) }
        let call = try await server.call("PUT", "/api/settings")
        XCTAssertEqual(call.body as NSDictionary?, ["recall_courses": ["b": true]])
        call.reply(["daily_goal": 5, "short_answers": true, "time_zone": "UTC", "goals": [5]])
        try await server.call("GET", "/api/curricula").reply(Reply.curricula())
        _ = try await save.value
        XCTAssertFalse(model.draft(all).changed)
    }

    func testAllYourCoursesIsSentAgainWhenOnlyTheReadAfterItFailed() async throws {
        try await load()
        let all = CurriculaList.allKey
        model.change(all) { $0.picked.remove("b") }
        let save = Task { try await model.save(all) }
        try await server.call("PUT", "/api/settings").reply(["daily_goal": 5, "short_answers": true, "time_zone": "UTC", "goals": [5]])
        try await server.call("GET", "/api/curricula").drop()
        _ = try? await save.value
        model.change(all) { $0.picked.insert("b") }
        XCTAssertEqual(model.draft(all).coursesToSend, ["b"])
    }

    // MARK: The newest daily choice

    private static let settings: [String: Any] = ["daily_goal": 5, "short_answers": true, "time_zone": "UTC", "goals": [5]]

    /// Taps "Use for daily" on an entry. The list after it has `saved`.
    private func choose(_ key: String, then saved: [[String: Any]]) async throws {
        let entry = try XCTUnwrap(model.list?.entry(key))
        let choose = Task { await model.choose(entry) }
        try await server.call("PUT", "/api/settings").reply(Self.settings)
        try await server.call("GET", "/api/curricula").reply(Reply.curricula(saved))
        _ = await choose.value
    }

    func testAChoiceInTheListWinsOverALostSave() async throws {
        let list = [Reply.entry("k", "Mine", ["a"]), Reply.entry("other", "Other", ["b"])]
        for source in ["other", CurriculaList.allKey] {
            try await load(list)
            model.change("k") { $0.name = "Yours"; $0.daily = true }
            try await loseSave("k", "/api/curricula/k")
            try await choose(source, then: list)
            XCTAssertFalse(model.draft("k").daily)
            let body = try await save("k", "PUT", "/api/curricula/k", answer: Reply.saved("k", list))
            XCTAssertEqual(body as NSDictionary, ["name": "Yours"], "Saving took daily recall back from \(source)")
        }
    }

    func testChoosingTheCurriculumItselfTicksItsBox() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        model.change("k") { $0.name = "Yours" }
        try await choose("k", then: [Reply.entry("k", "Mine", ["a"], daily: true)])
        XCTAssertTrue(model.draft("k").daily)
        XCTAssertFalse(model.draft("k").dailyToSend)
    }

    func testATickAfterTheChoiceCounts() async throws {
        try await saveOnTheWayToARecall()
        try await choose(CurriculaList.allKey, then: [Reply.entry("k", "First", ["a"])])
        model.change(nil) { $0.daily = true }
        let body = try await save(nil, "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "First", ["a"], daily: true)]))
        XCTAssertEqual(body as NSDictionary, ["daily": true])
    }

    func testAChoiceUnticksAPickThatWasSaved() async throws {
        try await load()
        model.change(nil) { $0.picked = ["a"]; $0.daily = true }
        _ = try await save(nil, "POST", "/api/curricula", answer: Reply.saved("k", [Reply.entry("k", nil, ["a"], daily: true)]))
        try await choose(CurriculaList.allKey, then: [Reply.entry("k", nil, ["a"])])
        XCTAssertFalse(model.draft(nil).daily)
        XCTAssertFalse(model.draft(nil).changed)
    }

    func testAPickThatWasNeverSavedKeepsItsBox() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        model.change(nil) { $0.picked = ["b"]; $0.daily = true }
        try await choose("k", then: [Reply.entry("k", "Mine", ["a"], daily: true)])
        XCTAssertTrue(model.draft(nil).daily)
    }

    func testTheChoiceCountsWhenTheReadAfterItFails() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        model.change("k") { $0.daily = true }
        try await loseSave("k", "/api/curricula/k")
        let all = try XCTUnwrap(model.list?.all)
        let choose = Task { await model.choose(all) }
        try await server.call("PUT", "/api/settings").reply(Self.settings)
        try await server.call("GET", "/api/curricula").drop()
        _ = await choose.value
        XCTAssertFalse(model.draft("k").dailyToSend)
    }

    func testAChoiceThatIsRefusedChangesNoBox() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        model.change("k") { $0.daily = true }
        let all = try XCTUnwrap(model.list?.all)
        let choose = Task { await model.choose(all) }
        try await server.call("PUT", "/api/settings").refuse("No")
        _ = await choose.value
        XCTAssertTrue(model.draft("k").daily)
    }

    func testSavingAnotherCurriculumForDailyIsANewerChoiceToo() async throws {
        let list = [Reply.entry("k", "Mine", ["a"]), Reply.entry("other", "Other", ["b"])]
        try await load(list)
        model.change("k") { $0.daily = true }
        try await loseSave("k", "/api/curricula/k")
        model.change("other") { $0.daily = true }
        _ = try await save("other", "PUT", "/api/curricula/other", answer: Reply.saved("other", [list[0], Reply.entry("other", "Other", ["b"], daily: true)]))
        XCTAssertFalse(model.draft("k").dailyToSend)
        XCTAssertFalse(model.draft("k").daily)
    }

    /// Making B the source fails, and then A, which is the source, is unticked.
    func testUntickingTheSourceWinsOverALostSave() async throws {
        let b = Reply.entry("b", "B", ["b"])
        try await load([Reply.entry("a", "A", ["a"], daily: true), b])
        model.change("b") { $0.name = "Better"; $0.daily = true }
        try await loseSave("b", "/api/curricula/b")
        model.change("a") { $0.daily = false }
        let untick = try await save("a", "PUT", "/api/curricula/a", answer: Reply.saved("a", [Reply.entry("a", "A", ["a"]), b]))
        XCTAssertEqual(untick as NSDictionary, ["daily": false])
        XCTAssertFalse(model.draft("b").daily)
        let retry = try await save("b", "PUT", "/api/curricula/b", answer: Reply.saved("b", [Reply.entry("a", "A", ["a"]), Reply.entry("b", "Better", ["b"])]))
        XCTAssertEqual(retry as NSDictionary, ["name": "Better"], "The retry took daily recall back")
    }

    func testAPlainUntickSendsFalseAndGoesBackToAllCourses() async throws {
        try await load([Reply.entry("a", "A", ["a"], daily: true)])
        model.change("a") { $0.daily = false }
        let body = try await save("a", "PUT", "/api/curricula/a", answer: Reply.saved("a", [Reply.entry("a", "A", ["a"])]))
        XCTAssertEqual(body as NSDictionary, ["daily": false])
        XCTAssertNil(model.list?.source.id)
        XCTAssertFalse(model.draft("a").daily)
        XCTAssertFalse(model.draft("a").changed)
    }

    /// Unticking one that isn't the source leaves the source as it is, so its box stays ticked.
    func testAnUntickThatMovesNothingKeepsTheSourceTicked() async throws {
        let list = [Reply.entry("a", "A", ["a"]), Reply.entry("b", "B", ["b"], daily: true)]
        try await load(list)
        model.change("b") { $0.name = "Better" }
        model.change("a") { $0.daily = true }
        try await loseSave("a", "/api/curricula/a")
        model.change("a") { $0.daily = false }
        let body = try await save("a", "PUT", "/api/curricula/a", answer: Reply.saved("a", list))
        XCTAssertEqual(body as NSDictionary, ["daily": false])
        XCTAssertTrue(model.draft("b").daily)
        XCTAssertFalse(model.draft("b").dailyToSend)
    }

    // MARK: How long a pick lasts

    /// "Recall now" with a name: it is saved, and then recall is refused.
    private func saveOnTheWayToARecall() async throws {
        try await load()
        model.change(nil) { $0.picked = ["a"]; $0.name = "First" }
        let body = try await save(nil, "POST", "/api/curricula", answer: Reply.saved("k", [Reply.entry("k", "First", ["a"])]))
        XCTAssertEqual(body["name"] as? String, "First")
    }

    func testTryingAgainOnTheScreenChangesTheSameCurriculum() async throws {
        try await saveOnTheWayToARecall()
        // Reading the list again, as pulling it down does, isn't leaving.
        try await load([Reply.entry("k", "First", ["a"])])
        model.change(nil) { $0.name = "Better" }
        let body = try await save(nil, "PUT", "/api/curricula/k", answer: Reply.saved("k", [Reply.entry("k", "Better", ["a"])]))
        XCTAssertEqual(body as NSDictionary, ["name": "Better"])
    }

    func testLeavingStartsANewPick() async throws {
        for leave in [{ self.app.path.removeLast() }, { self.app.show(.city) }, { self.app.open(.curriculum("k")) }] {
            app.tab = .you
            app.path = [.curricula]
            try await saveOnTheWayToARecall()
            model.change(nil) { $0.name = "Half typed" }
            leave()
            XCTAssertEqual(model.draft(nil), CurriculumDraft())
        }
        app.path = [.curricula]
        model.change(nil) { $0.picked = ["b"]; $0.name = "Second" }
        let body = try await save(nil, "POST", "/api/curricula", answer: Reply.saved("k2", [Reply.entry("k", "First", ["a"]), Reply.entry("k2", "Second", ["b"])]))
        XCTAssertEqual(body as NSDictionary, ["name": "Second", "course_ids": ["b"]])
    }

    func testLeavingWhileItSavesStartsANewPick() async throws {
        try await load()
        model.change(nil) { $0.picked = ["a"]; $0.name = "First" }
        let save = Task { try await model.save(nil) }
        let call = try await server.call("POST", "/api/curricula")
        app.path.removeLast()
        XCTAssertEqual(model.draft(nil).name, "First", "A save that may still fail lost the pick")
        call.reply(Reply.saved("k", [Reply.entry("k", "First", ["a"])]))
        _ = try await save.value
        XCTAssertEqual(model.draft(nil), CurriculumDraft())
    }

    func testAnUnsavedPickOutlastsAReloadAndAChangeOfTab() async throws {
        try await load()
        model.change(nil) { $0.picked = ["a", "c"]; $0.name = "Not yet" }
        app.show(.city)
        app.show(.you)
        app.open(.curricula)
        try await load()
        XCTAssertEqual(model.draft(nil).picked, ["a", "c"])
        XCTAssertEqual(model.draft(nil).name, "Not yet")
    }

    // MARK: A refresh that fails

    func testAFailedRefreshSaysSoAndKeepsTheList() async throws {
        try await load([Reply.entry("k", "Mine", ["a"])])
        let failing = Task { await model.load() }
        try await server.call("GET", "/api/curricula").drop()
        await failing.value
        XCTAssertNotNil(model.loadError)
        XCTAssertNotNil(model.list?.entry("k"))

        let retry = Task { await model.retry() }
        try await server.call("GET", "/api/curricula").reply(Reply.curricula())
        await retry.value
        XCTAssertNil(model.loadError)
        XCTAssertNil(model.list?.entry("k"))
    }

    func testEveryFailedRefreshIsReadOut() async throws {
        try await load()
        var heard: [String] = []
        model.announce = { heard.append($0) }
        for _ in 0..<2 {
            let failing = Task { await model.load() }
            try await server.call("GET", "/api/curricula").drop()
            await failing.value
        }
        XCTAssertEqual(heard.count, 2)
        XCTAssertEqual(heard.last, model.staleMessage)
    }

    func testAFailedReadFromBeforeSignOutIsDropped() async throws {
        let load = Task { await model.load() }
        let old = try await server.call("GET", "/api/curricula")
        app.signOut()
        old.drop()
        await load.value
        XCTAssertNil(model.loadError)
    }

    // MARK: The tree

    func testATopicOfTwoCoursesIsMixedWhenOneIsTicked() async throws {
        try await load()
        let topic = try XCTUnwrap(model.list?.groups.first { $0.title == "Two" }).courses.map(\.id)
        XCTAssertEqual(topic, ["a", "b"])
        XCTAssertEqual(model.draft(nil).ticks(topic), .off)
        model.change(nil) { $0.toggle(topic) }
        XCTAssertEqual(model.draft(nil).ticks(topic), .on)
        model.change(nil) { $0.picked.remove("a") }
        XCTAssertEqual(model.draft(nil).ticks(topic), .mixed)
        // A tap on a mixed box ticks the rest, and the next one clears it. Other topics stay as they are.
        model.change(nil) { $0.picked.insert("c"); $0.toggle(topic) }
        XCTAssertEqual(model.draft(nil).picked, ["a", "b", "c"])
        model.change(nil) { $0.toggle(topic) }
        XCTAssertEqual(model.draft(nil).ticks(topic), .off)
        XCTAssertEqual(model.draft(nil).picked, ["c"])
    }
}
