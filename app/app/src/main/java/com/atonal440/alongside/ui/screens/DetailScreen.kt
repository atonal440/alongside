package com.atonal440.alongside.ui.screens

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.graphics.shapes.Morph
import androidx.graphics.shapes.RoundedPolygon
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.EditSection
import com.atonal440.alongside.domain.TaskFacts
import com.atonal440.alongside.domain.TemporalPoint
import com.atonal440.alongside.domain.dateLabel
import com.atonal440.alongside.domain.displayDate
import com.atonal440.alongside.domain.formatEstimate
import com.atonal440.alongside.domain.friendlyDay
import com.atonal440.alongside.domain.friendlyStamp
import com.atonal440.alongside.domain.friendlyTime
import com.atonal440.alongside.domain.label
import com.atonal440.alongside.domain.parseInstant
import com.atonal440.alongside.domain.recurrenceLabel
import com.atonal440.alongside.domain.stepsForSeries
import com.atonal440.alongside.domain.stepsProblem
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.ExpressiveBadge
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.MarkdownText
import com.atonal440.alongside.ui.components.MorphShape
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.PriorityTag
import com.atonal440.alongside.ui.components.ProjectDot
import com.atonal440.alongside.ui.components.SectionLabel
import com.atonal440.alongside.ui.components.StepCheck
import com.atonal440.alongside.ui.components.StepsRing
import com.atonal440.alongside.ui.components.Tag
import com.atonal440.alongside.ui.components.TonalButton
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import kotlinx.coroutines.delay
import java.time.Instant

@OptIn(ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)
@Composable
fun DetailScreen(
    board: Board,
    taskId: String,
    onBack: () -> Unit,
    onOpenTask: (String) -> Unit,
    onComplete: (String) -> Unit,
    onToggleFocus: (Boolean) -> Unit,
    onNap: () -> Unit,
    onWake: () -> Unit,
    onSomeday: () -> Unit,
    onDelete: () -> Unit,
    /** Lets go of a task a series made: finished as it is when true, deleted otherwise. */
    onSkip: (finish: Boolean) -> Unit = {},
    onEditSeries: (String) -> Unit = {},
    onEdit: (EditSection?) -> Unit = {},
    onReopen: () -> Unit = {},
    onAddSubtask: (String) -> Unit = {},
    onMoveSubtask: (id: String, by: Int) -> Unit = { _, _ -> },
    onDetach: () -> Unit = {},
    /** Starts a new repeat filled in from this task. */
    onRepeat: () -> Unit = {},
    /** Makes these the steps of the series that made this task. */
    onUseSteps: (dutyId: String, steps: List<DutyStep>) -> Unit = { _, _ -> },
) {
    val c = LocalColors.current
    val facts = board.facts(taskId)
    if (facts == null) {
        Column(Modifier.fillMaxSize().background(c.ground).pointerInput(Unit) {}.statusBarsPadding()) {
            IconBtn(AppIcons.Back, "Back", onBack, Modifier.padding(12.dp), tonal = true)
            EmptyNote("This task isn't here any more.")
        }
        return
    }
    val task = facts.task
    val project = board.ws.project(task.project_id)
    val parent = task.parent_id?.let { board.ws.task(it) }
    val duty = board.ws.duty(task.duty_id)
    val waitingOn = remember(board, taskId) { board.ws.blockersOf(taskId) }
    val blocking = remember(board, taskId) { board.ws.blockingFrom(taskId) }
    val related = remember(board, taskId) { board.ws.relatedTo(taskId) }
    var menu by remember { mutableStateOf(false) }
    var skipping by remember(taskId) { mutableStateOf(false) }
    // The worker refuses new tasks in an archived project; what is already there can still be ordered or detached.
    val canAddSteps = !facts.isDone && !board.ws.isHidden(task.project_id)
    val newSteps = remember(board, taskId) { stepsForSeries(task, board.ws) }
    var reordering by remember(taskId) { mutableStateOf(false) }

    if (skipping) SkipDialog(task, board.ws.tasks, onSkip) { skipping = false }

    Column(Modifier.fillMaxSize().background(c.ground).statusBarsPadding().navigationBarsPadding().imePadding()) {
        // Expressive top bar with tonal back button, edit button, morphing Focus toggle, and menu.
        Row(
            Modifier.padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            IconBtn(AppIcons.Back, "Back", onBack, tonal = true)
            Spacer(Modifier.weight(1f))
            IconBtn(AppIcons.Edit, "Edit task", { onEdit(null) }, tonal = true)
            if (!facts.isDone && !facts.isDeferred) {
                FocusTogglePill(
                    focused = facts.isFocused,
                    onToggle = { onToggleFocus(!facts.isFocused) },
                )
            }
            Box {
                IconBtn(AppIcons.More, "More options", onClick = { menu = true }, tonal = true)
                DropdownMenu(
                    expanded = menu,
                    onDismissRequest = { menu = false },
                    shape = RoundedCornerShape(20.dp),
                    containerColor = c.surface,
                ) {
                    DropdownMenuItem(
                        text = { Text("Edit task", style = Type.label) },
                        leadingIcon = { Icon(AppIcons.Edit, null, Modifier.size(18.dp)) },
                        onClick = { menu = false; onEdit(null) },
                    )
                    if (!facts.isSomeday && !facts.isDone) {
                        DropdownMenuItem(
                            text = { Text("Move to someday", style = Type.label) },
                            leadingIcon = { Icon(AppIcons.Moon, null, Modifier.size(18.dp)) },
                            onClick = { menu = false; onSomeday() },
                        )
                    }
                    if (parent != null) {
                        DropdownMenuItem(
                            text = { Text("Make it its own task", style = Type.label) },
                            leadingIcon = { Icon(AppIcons.ExternalLink, null, Modifier.size(18.dp)) },
                            onClick = { menu = false; onDetach() },
                        )
                    }
                    duty?.let { series ->
                        DropdownMenuItem(
                            text = { Text("Edit repeat", style = Type.label) },
                            leadingIcon = { Icon(AppIcons.Repeat, null, Modifier.size(18.dp)) },
                            onClick = { menu = false; onEditSeries(series.id) },
                        )
                    }
                    if (canAddSteps && task.duty_id == null && parent == null && task.recurrence == null) {
                        DropdownMenuItem(
                            text = { Text("Make this repeat", style = Type.label) },
                            leadingIcon = { Icon(AppIcons.Repeat, null, Modifier.size(18.dp)) },
                            onClick = { menu = false; onRepeat() },
                        )
                    }
                    if (task.duty_id != null && !facts.isDone) {
                        DropdownMenuItem(
                            text = { Text("Skip this one", style = Type.label) },
                            leadingIcon = { Icon(AppIcons.ChevronRight, null, Modifier.size(18.dp)) },
                            onClick = { menu = false; skipping = true },
                        )
                    }
                    DropdownMenuItem(
                        text = { Text("Delete task", style = Type.label, color = c.urgentFg) },
                        leadingIcon = { Icon(AppIcons.Trash, null, Modifier.size(18.dp), tint = c.urgentFg) },
                        onClick = { menu = false; onDelete() },
                    )
                }
            }
        }

        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            if (parent != null) {
                Surface(
                    onClick = { onOpenTask(parent.id) },
                    modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 6.dp),
                    shape = CircleShape,
                    color = c.soft,
                ) {
                    Row(
                        Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(AppIcons.Back, null, Modifier.size(14.dp), tint = c.muted)
                        Text("Part of: ${parent.title}", style = Type.meta, color = c.ink, maxLines = 1)
                    }
                }
            }

            Row(
                Modifier.padding(start = 20.dp, end = 20.dp, top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (!facts.isDone && facts.steps.isNotEmpty()) StepsRing(facts.subtasksDone, facts.steps.size, size = 52.dp)
                Text(
                    task.title,
                    style = Type.title,
                    color = c.ink,
                    textDecoration = if (facts.isDone) TextDecoration.LineThrough else null,
                    modifier = Modifier.weight(1f),
                )
            }

            FlowRow(
                Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                facts.dateLabel()?.let {
                    if (it.urgent) Tag(it.text, c.urgentBg, c.urgentFg) else Tag(it.text, c.soft, c.ink)
                }
                if (task.isPlan) Tag("Plan", c.planBg, c.planFg)
                when {
                    facts.isDone -> Tag("Done", c.lime, c.onPeach)
                    facts.isSomeday -> Tag("Someday", c.soft, c.muted)
                    facts.isNapping -> Tag("Napping", c.soft, c.muted)
                    facts.isWaiting -> Tag("Waiting", c.soft, c.muted)
                }
                Surface(
                    onClick = { onEdit(EditSection.Project) },
                    shape = CircleShape,
                    color = c.card,
                ) {
                    Row(
                        Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (project != null) ProjectDot(project.id, 10.dp)
                        Text(project?.title ?: "Inbox", style = Type.tag, color = c.ink)
                        Icon(AppIcons.ChevronRight, null, Modifier.size(12.dp), tint = c.muted)
                    }
                }
                if (task.priority != Priority.NONE || task.estimate_minutes != null || facts.tags.isNotEmpty()) {
                    val edit = Modifier.clickable(onClickLabel = "Edit") { onEdit(EditSection.Planning) }
                    if (task.priority != Priority.NONE) PriorityTag(task.priority, edit, "${task.priority.label} priority")
                    task.estimate_minutes?.let { Tag("Takes ${formatEstimate(it)}", c.soft, c.ink, edit) }
                    facts.tags.forEach { Tag("@${it.title}", c.card, c.ink, edit) }
                } else if (!facts.isDone) {
                    Tag("+ Priority, time, tags", c.soft, c.muted, Modifier.clickable { onEdit(EditSection.Planning) })
                }
            }

            val next = facts.currentStep?.task
            if (task.kickoff_note != null || next != null) {
                KickoffCard(
                    note = task.kickoff_note,
                    next = next,
                    onEditKickoff = { onEdit(EditSection.Kickoff) },
                )
            } else if (!facts.isDone) {
                Surface(
                    onClick = { onEdit(EditSection.Kickoff) },
                    shape = RoundedCornerShape(20.dp),
                    color = c.soft,
                    border = BorderStroke(1.dp, c.line.copy(alpha = 0.65f)),
                    modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp).fillMaxWidth(),
                ) {
                    Row(
                        Modifier.padding(horizontal = 16.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(AppIcons.Flag, null, Modifier.size(16.dp), tint = c.muted)
                        Text("Add a starting point…", style = Type.label, color = c.muted)
                    }
                }
            }

            SectionHeaderWithAction(
                title = "Notes",
                actionLabel = if (!task.notes.isNullOrBlank()) "Edit" else null,
                onAction = { onEdit(EditSection.Notes) },
            )
            if (!task.notes.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(24.dp),
                    color = c.card,
                    modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth(),
                ) {
                    MarkdownText(
                        markdown = task.notes,
                        modifier = Modifier.padding(16.dp),
                        showLinkChips = true,
                    )
                }
            } else {
                Surface(
                    onClick = { onEdit(EditSection.Notes) },
                    shape = RoundedCornerShape(20.dp),
                    color = c.soft,
                    modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth(),
                ) {
                    Row(
                        Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(AppIcons.Notes, null, Modifier.size(18.dp), tint = c.muted)
                        Text("Add notes, links, or checklists…", style = Type.body, color = c.muted)
                    }
                }
            }

            if (!task.session_log.isNullOrBlank()) {
                SectionHeaderWithAction(
                    title = "Carry-forward note",
                    actionLabel = "Edit",
                    onAction = { onEdit(EditSection.SessionLog) },
                )
                Surface(
                    shape = RoundedCornerShape(24.dp),
                    color = c.card,
                    modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth(),
                ) {
                    MarkdownText(
                        markdown = task.session_log,
                        modifier = Modifier.padding(16.dp),
                        showLinkChips = true,
                    )
                }
            }

            if (facts.subtasks.isNotEmpty()) {
                SectionHeaderWithAction(
                    title = "Subtasks",
                    count = facts.subtasks.size,
                    actionLabel = if (facts.subtasks.size < 2) null else if (reordering) "Done" else "Reorder",
                    onAction = { reordering = !reordering },
                )
                facts.steps.forEachIndexed { index, step ->
                    val sub = step.task
                    val isNext = sub == next
                    SegmentedListItem(
                        onClick = { onOpenTask(sub.id) },
                        shapes = ListItemDefaults.segmentedShapes(index = index, count = facts.subtasks.size),
                        modifier = Modifier.padding(horizontal = 16.dp),
                        colors = ListItemDefaults.segmentedColors(
                            containerColor = if (isNext) c.focusBg else c.card,
                            contentColor = c.ink,
                        ),
                        contentPadding = PaddingValues(start = 6.dp, end = 14.dp, top = 6.dp, bottom = 6.dp),
                        leadingContent = {
                            StepCheck(step, onComplete = { onComplete(sub.id) })
                        },
                        trailingContent = if (reordering && facts.subtasks.size > 1) {
                            {
                                Row {
                                    if (index > 0) IconBtn(AppIcons.ArrowUp, "Move ${sub.title} up", { onMoveSubtask(sub.id, -1) }, size = 18.dp)
                                    if (index < facts.subtasks.lastIndex) IconBtn(AppIcons.ArrowDown, "Move ${sub.title} down", { onMoveSubtask(sub.id, 1) }, size = 18.dp)
                                }
                            }
                        } else if (isNext) {
                            { Tag("Next", c.peach, c.onPeach) }
                        } else {
                            null
                        },
                    ) {
                        Text(
                            sub.title,
                            style = Type.rowTitle.copy(fontSize = Type.body.fontSize),
                            color = if (sub.isDone) c.muted else c.ink,
                            textDecoration = if (sub.isDone) TextDecoration.LineThrough else null,
                        )
                    }
                    if (index < facts.subtasks.lastIndex) Spacer(Modifier.height(3.dp))
                }
            }
            if (canAddSteps) {
                if (facts.subtasks.isEmpty()) SectionLabel("Subtasks")
                Column(Modifier.padding(start = 16.dp, end = 16.dp, top = if (facts.subtasks.isEmpty()) 0.dp else 8.dp)) {
                    NameField("Add a subtask", "Add", onAddSubtask)
                }
                newSteps?.let { (series, steps) -> UseSteps(series, steps, onUseSteps) }
            }

            if (waitingOn.isNotEmpty()) {
                ConnectionsGroup(
                    label = "Waiting on",
                    tasks = waitingOn,
                    board = board,
                    isBlocker = true,
                    onOpenTask = onOpenTask,
                    onEditLinks = { onEdit(EditSection.Links) },
                )
            }
            if (blocking.isNotEmpty()) {
                ConnectionsGroup(
                    label = "Unlocks",
                    tasks = blocking,
                    board = board,
                    isBlocker = false,
                    onOpenTask = onOpenTask,
                    onEditLinks = { onEdit(EditSection.Links) },
                )
            }
            if (related.isNotEmpty()) {
                ConnectionsGroup(
                    label = "Related",
                    tasks = related,
                    board = board,
                    isBlocker = false,
                    onOpenTask = onOpenTask,
                    onEditLinks = { onEdit(EditSection.Links) },
                )
            }

            val details = detailFacts(
                f = facts,
                duty = duty,
                onEditDates = { onEdit(EditSection.Dates) },
                onNap = onNap,
                onEditSeries = onEditSeries,
            )
            if (details.isNotEmpty()) {
                SectionLabel("The details")
                details.forEachIndexed { index, fact ->
                    val leading: @Composable () -> Unit = {
                        ExpressiveBadge(fact.polygon, c.soft, size = 38.dp) {
                            Icon(fact.icon, null, Modifier.size(18.dp), tint = c.ink)
                        }
                    }
                    val body: @Composable () -> Unit = {
                        Column {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(fact.label, style = Type.meta, color = c.muted)
                                fact.tag?.let { Tag(it, c.soft, c.muted) }
                            }
                            Spacer(Modifier.height(2.dp))
                            Text(fact.value, style = Type.rowTitle.copy(fontSize = Type.body.fontSize), color = c.ink)
                        }
                    }
                    if (fact.onClick != null) {
                        SegmentedListItem(
                            onClick = fact.onClick,
                            shapes = ListItemDefaults.segmentedShapes(index = index, count = details.size),
                            modifier = Modifier.padding(horizontal = 16.dp),
                            colors = ListItemDefaults.segmentedColors(
                                containerColor = c.card,
                                contentColor = c.ink,
                            ),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                            leadingContent = leading,
                            trailingContent = {
                                Icon(AppIcons.ChevronRight, null, Modifier.size(18.dp), tint = c.muted)
                            },
                            content = body,
                        )
                    } else {
                        SegmentedListItem(
                            shapes = ListItemDefaults.segmentedShapes(index = index, count = details.size),
                            modifier = Modifier.padding(horizontal = 16.dp),
                            colors = ListItemDefaults.segmentedColors(
                                containerColor = c.card,
                                contentColor = c.ink,
                            ),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                            leadingContent = leading,
                            content = body,
                        )
                    }
                    if (index < details.lastIndex) Spacer(Modifier.height(3.dp))
                }
            }

            FlowRow(
                Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(
                    text = if (facts.target == null && facts.ownDeadlinePoint == null && facts.ownOpensPoint == null) {
                        "Set dates"
                    } else {
                        "Edit dates"
                    },
                    selected = false,
                    height = 36.dp,
                    leading = { Icon(AppIcons.Calendar, null, Modifier.size(15.dp), tint = c.ink) },
                    onClick = { onEdit(EditSection.Dates) },
                )
                FilterChip(
                    text = if (waitingOn.isEmpty() && blocking.isEmpty() && related.isEmpty()) {
                        "Link task"
                    } else {
                        "Edit links"
                    },
                    selected = false,
                    height = 36.dp,
                    leading = { Icon(AppIcons.Link, null, Modifier.size(15.dp), tint = c.ink) },
                    onClick = { onEdit(EditSection.Links) },
                )
            }

            Spacer(Modifier.height(24.dp))
        }

        if (!facts.isDone) {
            Row(
                Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 20.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val step = facts.currentStep
                val number = facts.steps.indexOf(step) + 1
                // The button is for the next step as soon as this one is done, so the second half of a double tap must not count.
                var settling by remember(taskId) { mutableStateOf(false) }
                LaunchedEffect(settling) { if (settling) { delay(SETTLE_MS); settling = false } }
                PrimaryButton(
                    text = when {
                        step == null -> "Mark done"
                        step.canFinish -> "Step $number done"
                        else -> "Open step $number"
                    },
                    icon = if (step == null || step.canFinish) AppIcons.Check else null,
                    onClick = {
                        when {
                            settling -> Unit
                            step == null -> onComplete(task.id)
                            step.canFinish -> { settling = true; onComplete(step.task.id) }
                            else -> onOpenTask(step.task.id)
                        }
                    },
                    modifier = Modifier.weight(1f),
                )
                if (facts.isDeferred) {
                    TonalButton("Wake it up", icon = AppIcons.Sun, onClick = onWake)
                } else {
                    TonalButton("Nap until…", icon = AppIcons.Moon, onClick = onNap)
                }
            }
        } else {
            Row(
                Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 20.dp),
            ) {
                TonalButton(
                    text = "Reopen task",
                    icon = AppIcons.Reopen,
                    onClick = onReopen,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

private const val SETTLE_MS = 600L

/** Shown when a task's steps are not the ones its series makes: from now on they can be. */
@Composable
internal fun UseSteps(series: Duty, steps: List<DutyStep>, onUse: (dutyId: String, steps: List<DutyStep>) -> Unit) {
    val problem = remember(series, steps) { stepsProblem(steps, series.lead_days, series.rrule) }
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("These steps differ from the ones this repeat makes.", style = Type.meta, color = LocalColors.current.muted)
        if (problem != null) LimitNote(problem) else TonalButton("Use these steps from now on", icon = AppIcons.Repeat, onClick = { onUse(series.id, steps) })
    }
}

@Composable
private fun SectionHeaderWithAction(
    title: String,
    count: Int? = null,
    actionLabel: String?,
    onAction: () -> Unit,
) {
    val c = LocalColors.current
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SectionLabel(title, count = count, modifier = Modifier.weight(1f))
        if (actionLabel != null) {
            Surface(
                onClick = onAction,
                shape = CircleShape,
                color = c.soft,
                modifier = Modifier.padding(end = 16.dp, top = 10.dp),
            ) {
                Text(
                    actionLabel,
                    style = Type.tag,
                    color = c.ink,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ConnectionsGroup(
    label: String,
    tasks: List<Task>,
    board: Board,
    isBlocker: Boolean,
    onOpenTask: (String) -> Unit,
    onEditLinks: () -> Unit,
) {
    val c = LocalColors.current
    SectionHeaderWithAction(
        title = label,
        count = tasks.size,
        actionLabel = "Edit",
        onAction = onEditLinks,
    )
    tasks.forEachIndexed { index, linked ->
        val linkedProject = linked.project_id?.let { board.ws.project(it)?.title }
        SegmentedListItem(
            onClick = { onOpenTask(linked.id) },
            shapes = ListItemDefaults.segmentedShapes(index = index, count = tasks.size),
            modifier = Modifier.padding(horizontal = 16.dp),
            colors = ListItemDefaults.segmentedColors(
                containerColor = c.card,
                contentColor = c.ink,
            ),
            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
            leadingContent = {
                ExpressiveBadge(
                    polygon = if (linked.isDone) MaterialShapes.Cookie4Sided else MaterialShapes.Circle,
                    containerColor = if (linked.isDone) c.limeContainer else c.soft,
                    size = 34.dp,
                ) {
                    Icon(
                        imageVector = when {
                            linked.isDone -> AppIcons.Check
                            isBlocker -> AppIcons.Lock
                            else -> AppIcons.Link
                        },
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                        tint = if (linked.isDone) c.onLimeContainer else c.ink,
                    )
                }
            },
            trailingContent = {
                Icon(AppIcons.ChevronRight, null, Modifier.size(18.dp), tint = c.muted)
            },
        ) {
            Column {
                Text(
                    linked.title,
                    style = Type.rowTitle.copy(fontSize = Type.body.fontSize),
                    color = if (linked.isDone) c.muted else c.ink,
                    textDecoration = if (linked.isDone) TextDecoration.LineThrough else null,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (linkedProject != null || linked.isDone) {
                    val subtitle = buildList {
                        if (linkedProject != null) add(linkedProject)
                        if (linked.isDone) add("Done")
                    }.joinToString(" · ")
                    Text(subtitle, style = Type.meta, color = c.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (index < tasks.lastIndex) Spacer(Modifier.height(3.dp))
    }
}

/** Tactile Focus toggle: morphs between a soft circle and a warm peach Sunny starburst when active. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun FocusTogglePill(focused: Boolean, onToggle: () -> Unit) {
    val c = LocalColors.current
    val haptic = LocalHapticFeedback.current
    val morph = remember { Morph(MaterialShapes.Circle, MaterialShapes.Sunny) }
    val progress by animateFloatAsState(
        targetValue = if (focused) 1f else 0f,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "focusMorph",
    )
    val spin by animateFloatAsState(
        targetValue = if (focused) 24f else 0f,
        animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
        label = "focusSpin",
    )
    val bg by animateColorAsState(
        targetValue = if (focused) c.peach else c.soft,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "focusBg",
    )
    val fg by animateColorAsState(
        targetValue = if (focused) c.onPeach else c.ink,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "focusFg",
    )
    val shape = remember(morph, progress) { MorphShape(morph, progress) }

    Box(
        Modifier
            .size(46.dp)
            .rotate(spin)
            .clip(shape)
            .background(bg)
            .clickable {
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                onToggle()
            }
            .semantics {
                selected = focused
                role = Role.Switch
                contentDescription = if (focused) "Stop focusing on this task" else "Focus on this task"
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            if (focused) AppIcons.StarFilled else AppIcons.Star,
            contentDescription = null,
            modifier = Modifier.rotate(-spin).size(20.dp),
            tint = fg,
        )
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun KickoffCard(note: String?, next: Task?, onEditKickoff: () -> Unit) {
    val c = LocalColors.current
    Column(
        Modifier
            .padding(start = 16.dp, end = 16.dp, top = 16.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(28.dp))
            .background(c.noteBg)
            .padding(18.dp),
    ) {
        if (note != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                ExpressiveBadge(MaterialShapes.Gem, c.peach.copy(alpha = 0.24f), size = 30.dp) {
                    Icon(AppIcons.Flag, null, Modifier.size(15.dp), tint = c.noteAccent)
                }
                Text("KICKOFF NOTE", style = Type.section, color = c.noteAccent, modifier = Modifier.weight(1f))
                Box(
                    Modifier
                        .size(32.dp)
                        .clip(CircleShape)
                        .clickable(role = Role.Button, onClick = onEditKickoff)
                        .semantics { contentDescription = "Edit kickoff note" },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(AppIcons.Edit, null, Modifier.size(16.dp), tint = c.noteMuted)
                }
            }
            MarkdownText(
                markdown = note,
                modifier = Modifier.padding(top = 12.dp),
                textColor = c.noteFg,
                mutedColor = c.noteMuted,
                linkColor = c.noteAccent,
                codeBg = c.navPill,
                quoteBarColor = c.noteAccent,
                baseStyle = Type.note,
                showLinkChips = false,
            )
        }
        if (next != null) {
            val rule = c.noteRule
            Column(
                Modifier
                    .padding(top = if (note != null) 16.dp else 0.dp)
                    .fillMaxWidth()
                    .drawBehind {
                        if (note != null) {
                            drawLine(
                                rule,
                                Offset.Zero,
                                Offset(size.width, 0f),
                                strokeWidth = 1.5.dp.toPx(),
                                pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 8f)),
                            )
                        }
                    }
                    .padding(top = if (note != null) 14.dp else 0.dp),
            ) {
                Text(
                    "NEXT STEP · ${next.title.uppercase()}",
                    style = Type.section.copy(lineHeight = Type.tag.lineHeight),
                    color = c.lime,
                )
                next.notes?.takeIf { it.isNotBlank() }?.let {
                    MarkdownText(
                        markdown = it,
                        modifier = Modifier.padding(top = 6.dp),
                        textColor = c.noteFg,
                        mutedColor = c.noteMuted,
                        linkColor = c.noteAccent,
                        codeBg = c.navPill,
                        quoteBarColor = c.noteAccent,
                        baseStyle = Type.body,
                        showLinkChips = false,
                    )
                }
            }
        }
    }
}

private data class DetailFact(
    val icon: ImageVector,
    val label: String,
    val value: String,
    val polygon: RoundedPolygon,
    val tag: String? = null,
    val onClick: (() -> Unit)? = null,
)

private fun dayAndTime(at: Instant, allDay: Boolean): String {
    val day = friendlyDay(com.atonal440.alongside.domain.dueDayOf(at, allDay, Clock.zone), withDayNumber = true)
    return if (allDay) day else "$day, ${friendlyTime(at)}"
}

private fun pointText(point: TemporalPoint): String {
    val day = friendlyDay(point.displayDate(), withDayNumber = true)
    return if (point is TemporalPoint.At) "$day, ${friendlyTime(point.at, point.zone)}" else day
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
private fun detailFacts(
    f: TaskFacts,
    duty: com.atonal440.alongside.data.Duty?,
    onEditDates: () -> Unit,
    onNap: () -> Unit,
    onEditSeries: (String) -> Unit,
): List<DetailFact> = buildList {
    f.target?.let {
        add(
            DetailFact(
                icon = AppIcons.Calendar,
                label = "Aiming for",
                value = dayAndTime(it, f.targetAllDay),
                polygon = MaterialShapes.Cookie4Sided,
                onClick = onEditDates,
            ),
        )
    }
    f.deadlinePoint?.let { point ->
        add(
            DetailFact(
                icon = AppIcons.Flag,
                label = "Deadline",
                value = pointText(point),
                polygon = MaterialShapes.SoftBurst,
                tag = if (f.deadlineInherited) "From parent" else null,
                onClick = onEditDates,
            ),
        )
    }
    f.opensPoint?.let { point ->
        add(
            DetailFact(
                icon = AppIcons.Lock,
                label = if (f.notYetOpen) "Opens" else "Opened",
                value = pointText(point),
                polygon = MaterialShapes.Clover4Leaf,
                tag = if (f.opensInherited) "From parent" else null,
                onClick = onEditDates,
            ),
        )
    }
    if (f.isNapping) {
        f.deferUntil?.let {
            add(
                DetailFact(
                    icon = AppIcons.Moon,
                    label = "Napping until",
                    value = dayAndTime(it, false),
                    polygon = MaterialShapes.Oval,
                    onClick = onNap,
                ),
            )
        }
    }
    recurrenceLabel(f.task)?.let { label ->
        if (duty != null) {
            val statusTag = when {
                duty.isEnded -> "Ended"
                duty.isPaused -> "Paused"
                else -> null
            }
            add(
                DetailFact(
                    icon = AppIcons.Repeat,
                    label = "Repeats",
                    value = recurrenceLabel(duty.rrule) ?: label,
                    polygon = MaterialShapes.Cookie6Sided,
                    tag = statusTag,
                    onClick = { onEditSeries(duty.id) },
                ),
            )
        } else {
            add(DetailFact(AppIcons.Repeat, "Repeats", label, MaterialShapes.Cookie6Sided))
        }
    }
    val created = parseInstant(f.task.created_at)
    val updated = parseInstant(f.task.updated_at)
    if (created != null || updated != null) {
        val text = buildString {
            created?.let { append("Created ${friendlyStamp(it)}") }
            if (updated != null && (created == null || updated != created)) {
                if (isNotEmpty()) append(" · ")
                append("Updated ${friendlyStamp(updated)}")
            }
        }
        if (text.isNotEmpty()) {
            add(DetailFact(AppIcons.Clock, "Activity", text, MaterialShapes.Arch))
        }
    }
}
