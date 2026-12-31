import SwiftUI

/// Curricula: what recall draws from. The list says which source daily recall uses, and the picker under it is a tree
/// of the learner's courses, to recall once or to save as a curriculum.
struct CurriculaView: View {
    @Environment(AppModel.self) private var app
    /// The session being opened, by the entry's key or `carryOnKey`.
    @State private var opening: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let carryOnKey = "carry-on"

    var body: some View {
        let model = app.curricula
        ScrollViewReader { scroll in
            Page(footer: false) {
                VStack(alignment: .leading, spacing: 14) {
                    StaleNote(model: model)
                    if let list = model.list {
                        if list.groups.isEmpty { noCourses } else { content(list, model, scroll) }
                    } else {
                        CurriculaLoading(model: model)
                    }
                }
                .padding(.top, 6)
                .id("top")
            }
            .refreshable { await model.load() }
            .onChange(of: model.listError) { _, error in
                guard let error else { return }
                withAnimation(reduceMotion ? nil : .default) { scroll.scrollTo("list-error", anchor: .bottom) }
                announce(error.message)
            }
        }
        .task {
            model.clearErrors()
            await model.load()
        }
    }

    private var noCourses: some View {
        VStack(alignment: .leading, spacing: 14) {
            PickerHead(title: "Curricula", note: "A curriculum is a set of your courses to recall together. Start a course first, then pick it here.")
            Button("Plan a course") { app.show(.city) }
                .buttonStyle(PillButtonStyle(fullWidth: true))
            Button("Browse the library") { app.show(.library) }
                .buttonStyle(PillButtonStyle(kind: .quiet, fullWidth: true))
        }
    }

    @ViewBuilder
    private func content(_ list: CurriculaList, _ model: CurriculaModel, _ scroll: ScrollViewProxy) -> some View {
        PickerHead(title: "Curricula", note: "A curriculum is a set of your courses to recall together. Daily recall draws from one choice at a time: all your courses, or one curriculum.")
        VStack(alignment: .leading, spacing: 10) {
            if let unfinished = list.unfinished {
                unfinishedRow(unfinished)
            }
            ForEach(list.entries, id: \.key) { entry in
                row(entry, model)
            }
            if let error = model.listError {
                ErrorNote(error: error, identifier: "curricula-error").id("list-error")
            }
        }
        .padding(12)
        .panel()
        .accessibilityElement(children: .contain)
        .accessibilityLabel("What daily recall draws from")

        Text("Pick courses").type(.titleSmall).accessibilityAddTraits(.isHeader)
            .padding(.top, 26)
            .accessibilityIdentifier("pick-courses")
        CoursePicker(key: nil, list: list) {
            // The new curriculum is in the list at the top.
            withAnimation(reduceMotion ? nil : .default) { scroll.scrollTo("top", anchor: .top) }
        }
    }

    private func unfinishedRow(_ unfinished: UnfinishedRecall) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                Text(RichText.plain(unfinished.label)).type(.cardTitle).accessibilityAddTraits(.isHeader)
                Text("Recall you started today · \(unfinished.left)").type(.sub).foregroundStyle(Theme.muted)
            }
            Button(opening == Self.carryOnKey ? "Opening..." : "Carry on") {
                open(Self.carryOnKey, RecallTarget(session: unfinished.session))
            }
            .buttonStyle(ChipButtonStyle(fill: Theme.surface))
            .disabled(opening != nil)
            .accessibilityLabel("Carry on with \(RichText.plain(unfinished.label))")
            .accessibilityIdentifier("carry-on")
        }
        .rowInset()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("unfinished-recall")
    }

    private func row(_ entry: CurriculaList.Entry, _ model: CurriculaModel) -> some View {
        let label = RichText.plain(entry.label)
        let unusable = entry.id != nil && entry.courseIds.isEmpty
        return VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                Text(label).type(.cardTitle).accessibilityAddTraits(.isHeader)
                Text(entry.recall.available ? "\(entry.courses) · \(entry.recall.label ?? "")" : entry.recall.reason ?? entry.courses)
                    .type(.sub).foregroundStyle(Theme.muted)
            }
            if !entry.recall.available, let next = entry.recall.next {
                NextCourseLink(next: next)
            }
            FlowLayout(spacing: 8) {
                Button(entry.daily ? "Daily recall" : "Use for daily") {
                    guard !entry.daily else { return }
                    choose(entry, model)
                }
                .buttonStyle(ChipButtonStyle(on: entry.daily, fill: Theme.surface))
                .disabled(unusable || model.working)
                .opacity(unusable ? 0.45 : 1)
                .accessibilityLabel("Use \(label) for daily recall")
                .accessibilityAddTraits(entry.daily ? .isSelected : [])
                .accessibilityIdentifier("daily-\(entry.key)")
                if let id = entry.id {
                    Button(opening == entry.key ? "Opening..." : "Recall now") { open(entry.key, RecallTarget(curriculumId: id)) }
                        .buttonStyle(ChipButtonStyle(fill: Theme.surface))
                        .disabled(!entry.recall.available || opening != nil)
                        .opacity(entry.recall.available ? 1 : 0.45)
                        .accessibilityLabel("Recall \(label) now")
                        .accessibilityIdentifier("recall-\(entry.key)")
                }
                Button("Edit") { app.open(.curriculum(entry.key)) }
                    .buttonStyle(ChipButtonStyle(fill: Theme.surface))
                    .accessibilityLabel("Edit \(label)")
                    .accessibilityIdentifier("edit-\(entry.key)")
            }
        }
        .rowInset()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("curriculum-\(entry.key)")
    }

    private func choose(_ entry: CurriculaList.Entry, _ model: CurriculaModel) {
        Task {
            guard let source = await model.choose(entry) else { return }
            announce("Daily recall draws from \(source).")
        }
    }

    private func open(_ key: String, _ target: RecallTarget) {
        guard opening == nil else { return }
        opening = key
        app.curricula.listError = nil
        let place = app.place
        Task {
            app.curricula.listError = await app.openRecall(target, from: place)
            opening = nil
        }
    }
}

/// Editing a curriculum, or the courses in "All your courses", with the same picker.
struct CurriculumEditView: View {
    let key: String
    @Environment(AppModel.self) private var app

    private var all: Bool { key == CurriculaList.allKey }

    var body: some View {
        let model = app.curricula
        Page(footer: false) {
            VStack(alignment: .leading, spacing: 14) {
                StaleNote(model: model)
                if let list = model.list, let entry = list.entry(key) {
                    PickerHead(title: all ? "All your courses" : RichText.plain(entry.label),
                               note: all ? "Daily recall uses these unless you choose a curriculum. New courses join by themselves."
                                   : "Change the courses or the name. Your courses and their schedule stay as they are.")
                    CoursePicker(key: key, list: list, done: leave)
                } else if model.list != nil {
                    // Deleted, here or somewhere else.
                    Color.clear.frame(height: 1).onAppear(perform: leave)
                } else {
                    CurriculaLoading(model: model)
                }
            }
            .padding(.top, 6)
        }
        .task {
            model.clearErrors()
            await model.load()
        }
    }

    /// Back to the list, unless the learner has gone somewhere else already.
    private func leave() {
        if app.path.last == .curriculum(key) { app.path.removeLast() }
    }
}

/// The tree of courses, with a box on each topic that ticks everything under it, and what to do with the choice.
private struct CoursePicker: View {
    /// The entry being edited, or nil for a new curriculum.
    let key: String?
    let list: CurriculaList
    /// Called once the choice is stored, or the curriculum deleted.
    let done: () -> Void

    @Environment(AppModel.self) private var app
    @State private var busy: Action?
    /// Delete takes two taps, so a curriculum isn't lost to a stray one.
    @State private var sure = false
    @FocusState private var naming: Bool

    private enum Action { case recall, save, delete }
    private var all: Bool { key == CurriculaList.allKey }

    var body: some View {
        let model = app.curricula
        let draft = model.draft(key)
        VStack(alignment: .leading, spacing: 14) {
            ForEach(list.groups, id: \.title) { group in
                topic(group, draft, model)
            }
            bar(draft, model)
        }
        .disabled(busy != nil || model.working)
        .onChange(of: model.pickError) { _, error in
            if let error { announce(error.message) }
        }
    }

    private func topic(_ group: CurriculaList.Group, _ draft: CurriculumDraft, _ model: CurriculaModel) -> some View {
        let ids = group.courses.map(\.id)
        return VStack(alignment: .leading, spacing: 8) {
            TickRow(title: RichText.plain(group.title), detail: plural(ids.count, "course"), state: draft.ticks(ids), heading: true) {
                model.change(key) { $0.toggle(ids) }
            }
            .padding(.bottom, 4)
            .accessibilityIdentifier("topic-\(group.title)")
            ForEach(group.courses) { course in
                let ticked = draft.picked.contains(course.id)
                TickRow(title: RichText.plain(course.title), detail: course.detail, state: ticked ? .on : .off, course: course.course) {
                    model.change(key) { if ticked { $0.picked.remove(course.id) } else { $0.picked.insert(course.id) } }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .inset()
                .padding(.leading, 14)
                .accessibilityIdentifier("pick-\(course.id)")
            }
        }
        .card(padding: 16)
        .accessibilityElement(children: .contain)
    }

    private func count(_ draft: CurriculumDraft) -> String {
        if !draft.picked.isEmpty { return "\(plural(draft.picked.count, "course")) picked" }
        return all ? "No courses. Daily recall will be off." : "No courses picked"
    }

    private func bar(_ draft: CurriculumDraft, _ model: CurriculaModel) -> some View {
        let none = draft.picked.isEmpty && !all
        return VStack(alignment: .leading, spacing: 14) {
            Text(count(draft)).type(.sub).foregroundStyle(Theme.muted).accessibilityIdentifier("picked-count")
            if !all {
                TextField("", text: Binding(get: { model.draft(key).name }, set: { name in model.change(key) { $0.name = name } }),
                          prompt: Text("Name it, if you like").foregroundStyle(Theme.muted))
                    .type(.body)
                    .foregroundStyle(Theme.paper)
                    .focused($naming)
                    .submitLabel(.done)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 14)
                    .frame(minHeight: 52)
                    .inset()
                    .accessibilityLabel("Curriculum name (optional)")
                    .accessibilityIdentifier("curriculum-name")
                TickRow(title: "Use for daily recall", state: draft.daily ? .on : .off) {
                    model.change(key) { $0.daily.toggle() }
                }
                .accessibilityIdentifier("use-for-daily")
            }
            if let error = model.pickError { ErrorNote(error: error, identifier: "picker-error") }
            VStack(spacing: 10) {
                if key == nil {
                    Button(busy == .recall ? "Opening..." : "Recall now") { recall(model) }
                        .buttonStyle(PillButtonStyle(fullWidth: true))
                        .disabled(none)
                        .accessibilityIdentifier("recall-picked")
                }
                Button(busy == .save ? "Saving..." : "Save") { save(model) }
                    .buttonStyle(PillButtonStyle(kind: key == nil ? .ink : .paper, fullWidth: true))
                    .disabled(none)
                    .accessibilityIdentifier("save-curriculum")
                if let key, !all {
                    Button(sure ? "Delete this curriculum?" : "Delete") { delete(key, model) }
                        .buttonStyle(LinkButtonStyle())
                        .accessibilityIdentifier("delete-curriculum")
                }
            }
        }
        .card(padding: 18)
    }

    /// Runs one of the buttons. An error shows under the picker, and the draft stays for another try.
    private func run(_ action: Action, _ model: CurriculaModel, _ work: @escaping () async throws -> Void) {
        guard busy == nil else { return }
        naming = false
        busy = action
        model.pickError = nil
        let place = app.place
        Task {
            do {
                try await work()
            } catch {
                // Not on a screen the learner has moved on to.
                if place == app.place { model.pickError = error as? APIError ?? .generic }
            }
            busy = nil
        }
    }

    private func save(_ model: CurriculaModel) {
        let place = app.place
        run(.save, model) {
            try await model.save(key)
            if key == nil { model.startOver() }
            if place == app.place {
                announce("Saved.")
                done()
            }
        }
    }

    private func recall(_ model: CurriculaModel) {
        let place = app.place
        run(.recall, model) {
            let draft = model.draft(nil)
            // A name or "Use for daily recall" says to keep it, so it is saved on the way.
            let keep = draft.id != nil || draft.daily || !draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let target = keep ? RecallTarget(curriculumId: try await model.save(nil)) : RecallTarget(courseIds: draft.picked.sorted())
            if let error = await app.openRecall(target, from: place) { throw error }
        }
    }

    private func delete(_ id: String, _ model: CurriculaModel) {
        guard sure else {
            sure = true
            announce("Delete this curriculum? Tap again to delete it.")
            return
        }
        let place = app.place
        run(.delete, model) {
            try await model.delete(id)
            if place == app.place {
                announce("Deleted.")
                done()
            }
        }
    }
}

/// A checkbox row: a topic, a course, or a choice.
private struct TickRow: View {
    let title: String
    var detail: String?
    let state: Ticks
    var heading = false
    var course: CourseSummary?
    let toggle: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 14) {
                box
                // At the largest text sizes the words need the width more than the picture does.
                if let course, !typeSize.isAccessibilitySize { CourseThumb(subject: course.art, onInk: true) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).type(heading ? .recallQuestion : .subMedium).foregroundStyle(Theme.paper)
                    if let detail { Text(detail).type(.sub).foregroundStyle(Theme.muted) }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([title, detail].compactMap { $0 }.joined(separator: ", "))
        .accessibilityValue(state == .on ? "Ticked" : state == .mixed ? "Partly ticked" : "Not ticked")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, toggle)
    }

    private var box: some View {
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        return ZStack {
            if state == .off {
                shape.strokeBorder(Theme.muted, lineWidth: 2)
            } else {
                shape.fill(Theme.yellow)
                Image(systemName: state == .on ? "checkmark" : "minus").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.ink)
            }
        }
        .frame(width: 28, height: 28)
    }
}

/// An error, with the course to carry on with when the server named one.
private struct ErrorNote: View {
    let error: APIError
    let identifier: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ErrorText(message: error.message).accessibilityIdentifier(identifier)
            if let next = error.next { NextCourseLink(next: next) }
        }
    }
}

private struct NextCourseLink: View {
    let next: NextCourse
    @Environment(AppModel.self) private var app

    var body: some View {
        Button("Carry on with \(RichText.plain(next.title))") { app.open(.course(next.id)) }
            .buttonStyle(LinkButtonStyle())
            .multilineTextAlignment(.leading)
            .accessibilityIdentifier("next-course")
    }
}

private struct PickerHead: View {
    let title: String
    let note: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).type(.heading).accessibilityAddTraits(.isHeader).accessibilityIdentifier("curricula-heading")
            Text(note).type(.sub).foregroundStyle(Theme.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, 4)
    }
}

/// Over a list that couldn't be read again: it stays on screen, and this says it may be old.
private struct StaleNote: View {
    let model: CurriculaModel

    var body: some View {
        if let message {
            VStack(alignment: .leading, spacing: 4) {
                ErrorText(message: message).accessibilityIdentifier("curricula-stale")
                Button("Try again") { Task { await model.retry() } }.buttonStyle(LinkButtonStyle()).accessibilityIdentifier("try-again")
            }
            // Trying again takes it away first, so a second failure is read out too.
            .onAppear { announce(message) }
        }
    }

    private var message: String? {
        guard model.list != nil, let error = model.loadError else { return nil }
        return "This list may be out of date. \(error)"
    }
}

/// Before the first list arrives: the loader, or why it didn't.
private struct CurriculaLoading: View {
    let model: CurriculaModel

    var body: some View {
        if let error = model.loadError {
            ErrorText(message: error)
            Button("Try again") { Task { await model.retry() } }.buttonStyle(PillButtonStyle()).accessibilityIdentifier("try-again")
        } else {
            WorkingView(title: "Gathering your courses").padding(22).panel()
        }
    }
}

private extension View {
    /// A row of the list: ink on the panel.
    func rowInset() -> some View {
        padding(.horizontal, 16)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .inset()
    }
}

@MainActor
private func announce(_ text: String) {
    UIAccessibility.post(notification: .announcement, argument: text)
}
