package com.atonal440.alongside.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.SampleData
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.ai.ModelAvailability
import com.atonal440.alongside.data.ai.ModelOutcome
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.QueuedOp
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.data.sync.RetainedReason
import com.atonal440.alongside.data.sync.SyncStatus
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.ChosenFilter
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.EditSection
import com.atonal440.alongside.domain.PlanningDraft
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.domain.QuickAddDraft
import com.atonal440.alongside.domain.Rhythm
import com.atonal440.alongside.domain.on
import com.atonal440.alongside.domain.sharedDraft
import com.atonal440.alongside.domain.taggedWith
import com.atonal440.alongside.ui.ExpressiveBottomDock
import com.atonal440.alongside.ui.Tab
import com.atonal440.alongside.ui.components.TaskRow
import com.atonal440.alongside.ui.screens.AppearanceSection
import com.atonal440.alongside.ui.screens.DetailScreen
import com.atonal440.alongside.ui.screens.EditTaskScreen
import com.atonal440.alongside.ui.screens.ListScreen
import com.atonal440.alongside.ui.screens.ProjectActions
import com.atonal440.alongside.ui.screens.ProjectScreen
import com.atonal440.alongside.ui.screens.ProjectsScreen
import com.atonal440.alongside.ui.screens.QuickAddCanvas
import com.atonal440.alongside.ui.screens.StepsEditor
import com.atonal440.alongside.ui.screens.ReviewActions
import com.atonal440.alongside.ui.screens.ReviewScreen
import com.atonal440.alongside.ui.screens.RoutinesScreen
import com.atonal440.alongside.ui.screens.TagsScreen
import com.atonal440.alongside.ui.screens.ViewActions
import com.atonal440.alongside.ui.theme.LocalColors
import java.time.LocalTime

/** The screens we render, each built from [SampleData] with no-op callbacks. */
class ScreenCase(val name: String, val content: @Composable () -> Unit)

private val board by lazy { Board(SampleData.workspace()) }

@Composable
private fun WithDock(tab: Tab, content: @Composable () -> Unit) {
    val c = LocalColors.current
    Box(Modifier.fillMaxSize().background(c.ground)) {
        content()
        ExpressiveBottomDock(
            tab = tab,
            onSelect = {},
            onNewTask = {},
            modifier = Modifier.align(Alignment.BottomCenter).padding(horizontal = 16.dp, vertical = 14.dp),
        )
    }
}

@Composable
private fun TaskList(chosen: ChosenFilter) = ListScreen(
    board = board, filter = chosen.on(board.ws), name = "Alex", sync = SyncStatus.Idle,
    onRefresh = {}, onSearch = {}, onOpenFilters = {}, onOpenTask = {}, onComplete = {}, onOpenSettings = {}, onOpenTags = {},
    views = ViewActions(onQuickView = {}, onOpen = {}, onSave = {}, onDiscard = {}, onEdit = {}, onChange = {}),
)

val screenCases: List<ScreenCase> = listOf(
    ScreenCase("tasks") {
        WithDock(Tab.Tasks) {
            TaskList(ChosenFilter())
        }
    },
    ScreenCase("steps") {
        // The middle step is current, so both neighbors peek in.
        val ws = board.ws.copy(tasks = board.ws.tasks.map { if (it.id == "t_tax_2") it.copy(status = TaskStatus.PENDING) else it })
        LazyColumn(Modifier.padding(vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            items(listOf("t_tax", "t_duties", "t_key")) { id ->
                val facts = Board(ws).facts(id)!!
                TaskRow(facts, ws.project(facts.task.project_id)?.title, onOpen = {}, onComplete = {}, emphasized = facts.isFocused)
            }
        }
    },
    ScreenCase("saved-filter") {
        WithDock(Tab.Tasks) {
            TaskList(ChosenFilter("f_errands", taggedWith("g_errand").copy(priority = listOf(Priority.URGENT, Priority.NONE))))
        }
    },
    ScreenCase("detail") {
        DetailScreen(
            board = board, taskId = "t_tax", onBack = {}, onOpenTask = {}, onComplete = {}, onToggleFocus = {},
            onNap = {}, onWake = {}, onSomeday = {}, onDelete = {},
        )
    },
    ScreenCase("edit-planning") {
        EditTaskScreen(
            board = board, task = board.ws.task("t_tax")!!, initialSection = EditSection.Planning,
            onSave = { _, _ -> }, onCreateProject = { "p_new" }, onDismiss = {},
        )
    },
    ScreenCase("review") {
        val at = "2026-10-02T09:00:00.000Z"
        val ws = Workspace(
            tasks = listOf(
                Task("t_fern", "Water the ferns", notes = "Two cups each, not the cactus.", deadline = """{"kind":"date","date":"2026-10-20","timezone":"UTC"}"""),
                Task("t_bike", "Fix the bike light", priority = Priority.HIGH),
            ),
        )
        val refused = listOf(
            Intent.SetContent("t_fern", title = "Water ferns and moss", setNotes = true, notes = "One cup each.") to RetainedReason.Conflict(409, "", 5),
            Intent.SetPriority("t_bike", Priority.HIGH) to RetainedReason.Conflict(409, "", 3),
            Intent.CreateProject("p_yard", "Yard") to RetainedReason.Rejected(422, "A project with this name was just archived."),
            Intent.SetProject("t_bike", "p_yard") to RetainedReason.Dependency("p_yard", "Not sent because what it depends on was rejected."),
        ).mapIndexed { i, (intent, reason) -> RetainedOp(i + 1L, QueuedOp(i + 1L, "c_$i", intent, null, at), reason) }
        ReviewScreen(refused, ws, ReviewActions({ _, _ -> }, {}, { _, _ -> }, {}, {}))
    },
    ScreenCase("tags") {
        TagsScreen(board = board, onShow = {}, onSave = { _, _ -> }, onDelete = {}, onClose = {})
    },
    ScreenCase("projects") {
        WithDock(Tab.Projects) { ProjectsScreen(board = board, onOpenProject = {}, onOpenInbox = {}, onReopenProject = {}, onNewProject = {}) }
    },
    ScreenCase("project") {
        ProjectScreen(
            board, "p_house",
            ProjectActions(
                onBack = {}, onOpenProject = {}, onEdit = {}, onAddSubproject = {}, onMove = {}, onArchive = {}, onReopen = {},
                onDelete = {}, onOpenTask = {}, onComplete = {}, onOpenSeries = {},
            ),
        )
    },
    ScreenCase("appearance") {
        Column(Modifier.padding(20.dp)) { AppearanceSection(ThemePrefs(systemColors = true), onTheme = {}) }
    },
    ScreenCase("routines") {
        WithDock(Tab.Routines) { RoutinesScreen(board = board, onOpenTask = {}, onOpenSeries = {}) }
    },
    ScreenCase("quick-add") {
        QuickAddCanvas(
            board = board,
            initialProject = null,
            availability = ModelAvailability.Available to null,
            downloadLine = null,
            onInterpret = { ModelOutcome(null, "", 0, 0) },
            onDownload = {},
            onCreate = { _, cb -> cb("t_preview") },
            onUndoCreate = {},
            onCreateProject = { "p_new" },
            onDismiss = {},
            initialDraft = QuickAddDraft(
                title = "Mail the Q3 estimated tax payment",
                projectId = board.ws.projects.firstOrNull { it.title == "Taxes" }?.id,
                date = Clock.today().plusDays(2),
                time = LocalTime.of(17, 0),
                kickoff = "Vouchers are in the blue folder. Pay from savings, not checking.",
                planning = PlanningDraft(estimate = "30m", tagIds = listOf("g_errand")),
            ),
            autoFocus = false,
        )
    },
    ScreenCase("routine-steps") {
        Column(Modifier.padding(16.dp)) {
            StepsEditor(
                listOf(DutyStep("Write the agenda", dayOffset = -4), DutyStep("Remind everyone", dayOffset = -1), DutyStep("Send the minutes", dayOffset = 2), DutyStep("Book the hall")),
                leadDays = 0, problem = null, onSteps = {}, onLeadDays = {},
            )
        }
    },
    ScreenCase("make-repeat") {
        QuickAddCanvas(
            board = board,
            initialProject = null,
            availability = ModelAvailability.Available to null,
            downloadLine = null,
            onInterpret = { ModelOutcome(null, "", 0, 0) },
            onDownload = {},
            onCreate = { _, cb -> cb("t_preview") },
            onUndoCreate = {},
            onCreateProject = { "p_new" },
            onDismiss = {},
            initialDraft = QuickAddDraft(
                title = "Garden club meeting", time = LocalTime.of(18, 0), repeatAfter = Clock.today().plusDays(5),
                steps = listOf(DutyStep("Write the agenda", dayOffset = -4), DutyStep("Remind everyone", dayOffset = -1), DutyStep("Send the minutes", dayOffset = 2), DutyStep("Book the hall")),
            ).withRhythm(Rhythm.TWO_WEEKS),
            autoFocus = false,
        )
    },
    ScreenCase("share") {
        QuickAddCanvas(
            board = board,
            initialProject = null,
            availability = ModelAvailability.Available to null,
            downloadLine = null,
            onInterpret = { ModelOutcome(null, "", 0, 0) },
            onDownload = {},
            onCreate = { _, cb -> cb("t_preview") },
            onUndoCreate = {},
            onCreateProject = { "p_new" },
            onDismiss = {},
            initialDraft = sharedDraft("https://example.com/recipes/leek-soup", "Leek and potato soup, the slow way"),
            autoFocus = false,
        )
    },
)
