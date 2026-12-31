package app.coursesmash.android.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.triStateToggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.coursesmash.android.AppModel
import app.coursesmash.android.Curricula
import app.coursesmash.android.Curriculum
import app.coursesmash.android.NextCourse
import app.coursesmash.android.Route
import app.coursesmash.android.Tab
import app.coursesmash.android.UnfinishedRecall
import app.coursesmash.android.art.art
import app.coursesmash.android.ui.CardColumn
import app.coursesmash.android.ui.Chip
import app.coursesmash.android.ui.ErrorText
import app.coursesmash.android.ui.Field
import app.coursesmash.android.ui.LinkButton
import app.coursesmash.android.ui.Pill
import app.coursesmash.android.ui.PillButton
import app.coursesmash.android.ui.T
import app.coursesmash.android.ui.Theme
import app.coursesmash.android.ui.TypeStyle
import app.coursesmash.android.ui.inset
import app.coursesmash.android.ui.plain
import app.coursesmash.android.ui.plural
import app.coursesmash.android.ui.tag
import kotlinx.coroutines.launch

private const val MAX_NAME = 60
private val TickShape = RoundedCornerShape(9.dp)
private val RowTitle = TypeStyle(21, FontWeight.SemiBold, -0.02f, 1.2f)

/** Curricula: what recall draws from, and the tree of courses to pick a new one from. */
@Composable
fun CurriculaScreen(model: AppModel) {
    val curricula = model.curricula
    LaunchedEffect(Unit) { curricula.open() }
    Page {
        val data = curricula.data
        if (data == null) return@Page opening(model)
        if (data.groups.isEmpty()) {
            item("head") { CurriculaHead("Curricula", "A curriculum is a set of your courses to recall together. Start a course first, then pick it here.") }
            item("start") {
                Buttons {
                    PillButton("Plan a course", { model.show(Tab.City) }, tag = "plan-course")
                    PillButton("Browse the library", { model.show(Tab.Library) }, kind = Pill.Quiet, tag = "browse-library")
                }
            }
            return@Page
        }
        item("head") {
            CurriculaHead("Curricula", "A curriculum is a set of your courses to recall together. Daily recall draws from one choice at a time: all your courses, or one curriculum.")
        }
        notRefreshed(model)
        item("list") {
            CardColumn(padding = 14.dp) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    data.unfinished?.let { UnfinishedRow(model, it) }
                    for (curriculum in listOf(data.all) + data.curricula) CurriculumRow(model, curriculum)
                    Failed(model, CurriculaModel.LIST)
                }
            }
        }
        item("pick") { T("Pick courses", TypeStyle.TitleLarge, Modifier.padding(top = 40.dp, bottom = 18.dp).testTag("pick-courses"), heading = true) }
        picker(model, data, CurriculaModel.NEW, saved = {})
    }
}

/** The same picker, changing one curriculum or "All your courses". Saving and deleting go back to the list. */
@Composable
fun EditCurriculumScreen(model: AppModel, route: Route.EditCurriculum) {
    val curricula = model.curricula
    val all = route.id == CurriculaModel.ALL
    LaunchedEffect(Unit) { curricula.open() }
    val data = curricula.data
    val editing = curricula.curriculum(route.id)
    // Deleted somewhere else.
    LaunchedEffect(data != null && editing == null) { if (data != null && editing == null) model.leave(route) }
    Page {
        if (data == null || editing == null) return@Page opening(model)
        item("head") {
            CurriculaHead(
                if (all) "All your courses" else plain(editing.label),
                if (all) "Daily recall uses these unless you choose a curriculum. New courses join by themselves."
                else "Change the courses or the name. Your courses and their schedule stay as they are.",
            )
        }
        notRefreshed(model)
        picker(model, data, route.id, saved = { model.leave(route) })
    }
}

private fun LazyListScope.opening(model: AppModel) = item("opening") {
    val scope = rememberCoroutineScope()
    val failure = model.curricula.loadError
    if (failure == null) WorkingPanel(model, "Gathering your courses") else {
        Column(Modifier.padding(top = 20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            ErrorText(failure)
            PillButton("Try again", { scope.launch { model.curricula.load() } }, tag = "try-again")
        }
    }
}

/** The list on screen is from before, because reading it again failed. */
private fun LazyListScope.notRefreshed(model: AppModel) {
    val failure = model.curricula.loadError ?: return
    item("not-refreshed") {
        val scope = rememberCoroutineScope()
        Column(Modifier.padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            ErrorText("This list may be out of date. $failure", Modifier.semantics { liveRegion = LiveRegionMode.Polite }, tag = "curricula-stale")
            PillButton("Try again", { scope.launch { model.curricula.load() } }, kind = Pill.Quiet, tag = "try-again")
        }
    }
}

/** Reads out what a change did, once, on whatever screen the learner is on by then. */
@Composable
fun Announce(curricula: CurriculaModel) {
    val view = LocalView.current
    LaunchedEffect(curricula.notice) {
        curricula.notice?.let {
            view.announceForAccessibility(it)
            curricula.notice = null
        }
    }
}

@Composable
private fun CurriculaHead(title: String, note: String) {
    Column(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        T(title, TypeStyle.PageTitle, Modifier.testTag("curricula-title"), heading = true)
        T(note, TypeStyle.Small, color = Theme.Muted)
    }
}

/** Buttons side by side, or one under another when large text leaves no room. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Buttons(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    FlowRow(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) { content() }
}

@Composable
private fun ListRow(title: String, note: String, tag: String, next: @Composable () -> Unit = {}, actions: @Composable () -> Unit) {
    Column(Modifier.tag(tag).fillMaxWidth().inset().padding(horizontal = 16.dp, vertical = 16.dp)) {
        T(plain(title), RowTitle, heading = true)
        T(note, TypeStyle.Small, Modifier.padding(top = 4.dp), color = Theme.Muted)
        next()
        Buttons(Modifier.padding(top = 12.dp), actions)
    }
}

/** The recall started earlier today, with the way back into it. */
@Composable
private fun UnfinishedRow(model: AppModel, unfinished: UnfinishedRecall) {
    ListRow(unfinished.label, "Recall you started today · ${unfinished.left}", tag = "unfinished-recall") {
        Chip("Carry on", { model.curricula.carryOn(unfinished.session) }, minHeight = 48.dp, enabled = !model.recall.busy, onInk = true, tag = "carry-on")
    }
}

@Composable
private fun CurriculumRow(model: AppModel, curriculum: Curriculum) {
    val curricula = model.curricula
    val recall = curriculum.recall
    val label = plain(curriculum.label)
    ListRow(
        label,
        if (recall.available) "${curriculum.courses} · ${recall.label}" else recall.reason ?: curriculum.courses,
        tag = "curriculum-row",
        next = { if (!recall.available) CarryOnWith(model, recall.next) },
    ) {
        Chip(
            if (curriculum.daily) "Daily recall" else "Use for daily",
            { if (!curriculum.daily) curricula.choose(curriculum.id) },
            Modifier.semantics {
                contentDescription = "Use $label for daily recall"
                selected = curriculum.daily
            },
            on = curriculum.daily, minHeight = 48.dp, onInk = true, tag = "use-daily",
            enabled = curriculum.daily || !curricula.saving && (curriculum.id == null || curriculum.courseIds.isNotEmpty()),
        )
        curriculum.id?.let { id ->
            Chip(
                "Recall now", { curricula.recallNow(id) }, Modifier.semantics { contentDescription = "Recall $label now" },
                minHeight = 48.dp, onInk = true, enabled = recall.available && !model.recall.busy && !curricula.saving, tag = "recall-now",
            )
        }
        Chip(
            "Edit", { model.open(Route.EditCurriculum(curriculum.id ?: CurriculaModel.ALL)) }, Modifier.semantics { contentDescription = "Edit $label" },
            minHeight = 48.dp, onInk = true, tag = "edit-curriculum",
        )
    }
}

/** What went wrong here, with the course to carry on with when that is what it takes. */
@Composable
private fun Failed(model: AppModel, place: String) {
    val failure = model.curricula.failure?.takeIf { it.place == place } ?: return
    Column {
        ErrorText(failure.message, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, tag = "curricula-error")
        CarryOnWith(model, failure.next)
    }
}

@Composable
private fun CarryOnWith(model: AppModel, next: NextCourse?) {
    if (next != null) LinkButton("Carry on with ${plain(next.title)}", { model.open(Route.Course(next.id)) }, Modifier.heightIn(min = 48.dp), tag = "carry-on-with", color = Theme.Paper)
}

/** The tree of courses, with a box on each topic that ticks everything under it, then the name and what to do with the choice. */
private fun LazyListScope.picker(model: AppModel, data: Curricula, key: String, saved: () -> Unit) {
    items(data.groups, key = { "group-${it.title}" }) { group -> GroupCard(model, group, key) }
    item("picker-bar") { PickerBar(model, data, key, saved) }
}

/** A topic's box: ticked when all its courses are picked, and mixed when only some are. */
internal fun tickOf(courses: List<String>, picked: Set<String>): ToggleableState = when (courses.count { it in picked }) {
    0 -> ToggleableState.Off
    courses.size -> ToggleableState.On
    else -> ToggleableState.Indeterminate
}

@Composable
private fun GroupCard(model: AppModel, group: Curricula.Group, key: String) {
    val curricula = model.curricula
    val picked = curricula.draft(key).now.picked
    val ids = group.courses.map { it.id }
    CardColumn(Modifier.padding(bottom = Theme.Gap), padding = 14.dp) {
        TickRow(tickOf(ids, picked), { curricula.toggle(key, ids) }, enabled = !curricula.saving, tag = "pick-group") {
            Column {
                T(plain(group.title), RowTitle)
                T(plural(group.courses.size, "course"), TypeStyle.Small, color = Theme.Muted)
            }
        }
        Column(Modifier.padding(start = 14.dp, top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (course in group.courses) {
                TickRow(ToggleableState(course.id in picked), { curricula.toggle(key, listOf(course.id)) }, enabled = !curricula.saving, tag = "pick-course", onInk = true) {
                    course.course?.let { Thumb(model, model.city.building(it.art), onInk = true) }
                    Column(Modifier.weight(1f)) {
                        T(plain(course.title), TypeStyle.SmallMedium)
                        T(course.detail, TypeStyle.Small, color = Theme.Muted)
                    }
                }
            }
        }
    }
}

/** A row that ticks as one: its box, then what it is for. A screen reader hears the words and the box's state, mixed included. */
@Composable
private fun TickRow(state: ToggleableState, onClick: () -> Unit, enabled: Boolean, tag: String, onInk: Boolean = false, content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    Row(
        Modifier.tag(tag).fillMaxWidth()
            .triStateToggleable(state, remember { MutableInteractionSource() }, indication = null, enabled = enabled, role = Role.Checkbox, onClick = onClick)
            .then(if (onInk) Modifier.inset().padding(horizontal = 12.dp, vertical = 10.dp) else Modifier)
            .heightIn(min = 48.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Tick(state)
        content()
    }
}

/** The kit's checkbox: an outline, or yellow with a tick, or with a dash when only some of a topic is picked. */
@Composable
private fun Tick(state: ToggleableState) {
    val box = Modifier.size(28.dp)
    if (state == ToggleableState.Off) return Box(box.border(2.dp, Theme.Muted, TickShape))
    Canvas(box.background(Theme.Yellow, TickShape)) {
        val w = size.width
        if (state == ToggleableState.On) {
            val path = Path().apply { moveTo(w * 0.28f, w * 0.52f); lineTo(w * 0.44f, w * 0.68f); lineTo(w * 0.73f, w * 0.34f) }
            drawPath(path, Theme.Ink, style = Stroke(3.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        } else {
            drawLine(Theme.Ink, Offset(w * 0.28f, w * 0.5f), Offset(w * 0.72f, w * 0.5f), 3.dp.toPx(), StrokeCap.Round)
        }
    }
}

@Composable
private fun PickerBar(model: AppModel, data: Curricula, key: String, saved: () -> Unit) {
    val curricula = model.curricula
    val focus = LocalFocusManager.current
    val all = key == CurriculaModel.ALL
    val new = key == CurriculaModel.NEW
    val choice = curricula.draft(key).now
    val chosen = data.groups.sumOf { group -> group.courses.count { it.id in choice.picked } }
    val ready = !curricula.saving && !model.recall.busy && (chosen > 0 || all)
    CardColumn(Modifier.testTag("picker-bar"), padding = 18.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            T(
                if (chosen > 0) "${plural(chosen, "course")} picked" else if (all) "No courses. Daily recall will be off." else "No courses picked",
                TypeStyle.Small, Modifier.testTag("picker-count").semantics { liveRegion = LiveRegionMode.Polite }, color = Theme.Muted,
            )
            if (!all) {
                Field(
                    choice.name, { text -> curricula.change(key) { it.copy(name = text.take(MAX_NAME)) } },
                    label = "Curriculum name (optional)", placeholder = "Name it, if you like", tag = "curriculum-name",
                )
                TickRow(ToggleableState(choice.daily), { curricula.change(key) { it.copy(daily = !it.daily) } }, enabled = !curricula.saving, tag = "pick-daily") {
                    T("Use for daily recall", TypeStyle.Small)
                }
            }
            Failed(model, key)
            Buttons {
                if (new) PillButton("Recall now", { focus.clearFocus(); curricula.recallPicked() }, enabled = ready, tag = "picker-recall")
                PillButton(
                    if (curricula.saving) "Saving..." else "Save", { focus.clearFocus(); curricula.save(key, saved) },
                    kind = if (new) Pill.Ink else Pill.Paper, enabled = ready, tag = "picker-save",
                )
                if (!new && !all) {
                    // Two steps, so a curriculum isn't lost to one stray tap.
                    var sure by rememberSaveable { mutableStateOf(false) }
                    LinkButton(
                        if (sure) "Delete this curriculum?" else "Delete",
                        { if (sure) curricula.delete(key, saved) else sure = true },
                        Modifier.padding(start = 12.dp).heightIn(min = 48.dp), tag = "picker-delete",
                    )
                }
            }
        }
    }
}
