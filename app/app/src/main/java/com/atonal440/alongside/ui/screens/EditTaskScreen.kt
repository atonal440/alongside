package com.atonal440.alongside.ui.screens

import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.EditSection
import com.atonal440.alongside.domain.LinkKind
import com.atonal440.alongside.domain.TaskEditDraft
import com.atonal440.alongside.domain.displayDate
import com.atonal440.alongside.domain.friendlyDay
import com.atonal440.alongside.domain.linkCandidateConflicts
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.ExpressiveBadge
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.MarkdownText
import com.atonal440.alongside.ui.components.ProjectDot
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import kotlinx.coroutines.delay
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.TemporalAdjusters
import java.util.Locale

private enum class DateRoleTarget { AimingFor, Deadline, Opens }

private fun formatEditTime(time: LocalTime): String =
    DateTimeFormatter.ofPattern("h:mm a", Locale.getDefault()).format(time).lowercase(Locale.getDefault())

private fun editQuickDays(): List<Pair<String, LocalDate>> {
    val today = Clock.today()
    return listOf(
        "Today" to today,
        "Tomorrow" to today.plusDays(1),
        "Weekend" to today.with(TemporalAdjusters.nextOrSame(DayOfWeek.SATURDAY)),
        "Next week" to today.with(TemporalAdjusters.next(DayOfWeek.MONDAY)),
    )
}

/** One opening of the editor. Not a data class: opening the same task again is a new session with a fresh draft. */
class EditSession(val task: Task, val section: EditSection?)

/**
 * Shows the editor for [session] over the app. The editor belongs to the session rather than to the task in
 * [board], so its draft stays up when a sync removes the task, and while the editor animates away.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun EditTaskOverlay(
    session: EditSession?,
    board: Board,
    onSave: (task: Task, initial: TaskEditDraft, draft: TaskEditDraft) -> Unit,
    onDismiss: () -> Unit,
) {
    val spatialSpec = MaterialTheme.motionScheme.defaultSpatialSpec<IntOffset>()
    val effectsSpec = MaterialTheme.motionScheme.defaultEffectsSpec<Float>()
    val fastEffectsSpec = MaterialTheme.motionScheme.fastEffectsSpec<Float>()
    AnimatedContent(
        targetState = session,
        transitionSpec = {
            (slideInVertically(spatialSpec) { it / 2 } + fadeIn(effectsSpec)) togetherWith
                (slideOutVertically(spatialSpec) { it / 2 } + fadeOut(fastEffectsSpec)) using SizeTransform(clip = false)
        },
        label = "editTask",
    ) { shown ->
        if (shown != null) {
            val live = board.ws.task(shown.task.id)
            EditTaskScreen(
                board = board,
                task = live ?: shown.task,
                initialSection = shown.section,
                open = transition.targetState == EnterExitState.Visible,
                taskGone = live == null,
                onSave = { initial, draft -> live?.let { onSave(it, initial, draft) } },
                onDismiss = onDismiss,
            )
        }
    }
}

/**
 * @param open false while the editor animates away, when it must not save or close a second time.
 * @param taskGone the task was deleted elsewhere while it was being edited: nothing can be saved, but the text can be copied.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
fun EditTaskScreen(
    board: Board,
    task: Task,
    initialSection: EditSection? = null,
    open: Boolean = true,
    taskGone: Boolean = false,
    onSave: (initial: TaskEditDraft, draft: TaskEditDraft) -> Unit,
    onDismiss: () -> Unit,
) {
    val c = LocalColors.current
    val initial = remember(task.id) { TaskEditDraft.from(task, board.ws) }
    var draft by remember(task.id) { mutableStateOf(initial) }
    val facts = remember(board, task.id) { board.facts(task.id) }

    var showSessionLog by remember(task.id) {
        mutableStateOf(initial.sessionLog.isNotEmpty() || initialSection == EditSection.SessionLog)
    }
    var notesPreview by remember(task.id) { mutableStateOf(false) }
    var confirmDiscard by remember { mutableStateOf(false) }
    var linkKind by remember { mutableIntStateOf(0) }
    var linkQuery by remember { mutableStateOf("") }
    var pickingDateFor by remember { mutableStateOf<DateRoleTarget?>(null) }
    var pickingTimeFor by remember { mutableStateOf<DateRoleTarget?>(null) }

    val requesters = remember { EditSection.entries.associateWith { BringIntoViewRequester() } }
    LaunchedEffect(task.id, initialSection) {
        if (initialSection != null) {
            delay(80)
            requesters[initialSection]?.bringIntoView()
        }
    }

    val hasChanges = draft.hasChanges(initial)
    val dateError = draft.dateWindowError()
    val canSave = open && !taskGone && draft.canSave(initial)

    fun requestClose() {
        if (!open) return
        if (hasChanges) confirmDiscard = true else onDismiss()
    }

    BackHandler(enabled = open) { requestClose() }

    Column(
        Modifier
            .fillMaxSize()
            .background(c.ground)
            .pointerInput(Unit) {} // Taps on empty parts must not reach the screen underneath.
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .padding(start = 12.dp, end = 16.dp, top = 10.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            IconBtn(AppIcons.Close, "Close", ::requestClose, tonal = true)
            Text("Edit task", style = Type.rowTitle, color = c.ink, modifier = Modifier.weight(1f))
            Surface(
                onClick = { onSave(initial, draft); onDismiss() },
                enabled = canSave,
                shape = CircleShape,
                color = if (canSave) c.peach else c.soft,
                contentColor = if (canSave) c.onPeach else c.muted,
            ) {
                Row(
                    Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(AppIcons.Check, null, Modifier.size(16.dp))
                    Text("Save", style = Type.label)
                }
            }
        }

        if (taskGone && open) {
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = c.urgentBg,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            ) {
                Text(
                    "This task no longer exists. It may have been deleted on another device, so it can't be saved. Copy any text you want to keep before you close.",
                    style = Type.body,
                    color = c.urgentFg,
                    modifier = Modifier.padding(14.dp).semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
        }

        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // 1. Title & Kind
            EditorCard(Modifier.bringIntoViewRequester(requesters.getValue(EditSection.Title))) {
                SheetLabel("What")
                Field(draft.title, { draft = draft.copy(title = it) }, "Task title", Type.rowTitle)
                if (draft.title.isBlank()) LimitNote("Title cannot be empty.")
                if (draft.titleTooLong) {
                    LimitNote("Titles can be up to ${TaskLimits.TITLE_MAX} characters (this is ${draft.title.trim().length}).")
                }
                Spacer(Modifier.height(12.dp))
                Segmented(listOf("Action", "Plan"), if (draft.plan) 1 else 0) {
                    draft = draft.copy(plan = it == 1)
                }
            }

            // 2. Project
            EditorCard(Modifier.bringIntoViewRequester(requesters.getValue(EditSection.Project))) {
                SheetLabel("Project")
                val activeProjects = remember(board) { board.ws.projects.filter { it.isActive } }
                val archivedSelected = remember(board, draft.projectId) {
                    draft.projectId?.let { board.ws.project(it) }?.takeIf { !it.isActive }
                }
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FilterChip(
                        text = "Inbox",
                        selected = draft.projectId == null,
                        height = 38.dp,
                        sheetStyle = true,
                        onClick = { draft = draft.copy(projectId = null) },
                    )
                    activeProjects.forEach { p ->
                        FilterChip(
                            text = p.title,
                            selected = draft.projectId == p.id,
                            height = 38.dp,
                            sheetStyle = true,
                            leading = { ProjectDot(p.id, 9.dp) },
                            onClick = { draft = draft.copy(projectId = p.id) },
                        )
                    }
                    archivedSelected?.let { p ->
                        FilterChip(
                            text = "${p.title} (Archived)",
                            selected = true,
                            height = 38.dp,
                            sheetStyle = true,
                            leading = { ProjectDot(p.id, 9.dp) },
                            onClick = { draft = draft.copy(projectId = p.id) },
                        )
                    }
                }
            }

            EditorCard(Modifier.bringIntoViewRequester(requesters.getValue(EditSection.Planning))) {
                PlanningFields(draft.planning, board.ws) { draft = draft.copy(planning = it) }
            }

            // 3. Kickoff note
            Surface(
                shape = RoundedCornerShape(24.dp),
                color = c.noteBg,
                modifier = Modifier
                    .fillMaxWidth()
                    .bringIntoViewRequester(requesters.getValue(EditSection.Kickoff)),
            ) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        ExpressiveBadge(MaterialShapes.Gem, c.peach.copy(alpha = 0.24f), size = 28.dp) {
                            Icon(AppIcons.Flag, null, Modifier.size(14.dp), tint = c.noteAccent)
                        }
                        Text("KICKOFF NOTE", style = Type.section, color = c.noteAccent)
                    }
                    Box(Modifier.fillMaxWidth()) {
                        if (draft.kickoffNote.isEmpty()) {
                            Text("What future-you needs first…", style = Type.note, color = c.noteMuted)
                        }
                        BasicTextField(
                            value = draft.kickoffNote,
                            onValueChange = { draft = draft.copy(kickoffNote = it) },
                            textStyle = Type.note.copy(color = c.noteFg),
                            cursorBrush = SolidColor(c.peach),
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (draft.kickoffTooLong) {
                        LimitNote("Kickoff notes can be up to ${TaskLimits.KICKOFF_MAX} characters (this is ${draft.kickoffNote.trim().length}).")
                    }
                }
            }

            // 4. Notes (Markdown Write / Preview)
            EditorCard(Modifier.bringIntoViewRequester(requesters.getValue(EditSection.Notes))) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text("NOTES", style = Type.section, color = c.muted)
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        FilterChip(
                            text = "Write",
                            selected = !notesPreview,
                            height = 32.dp,
                            sheetStyle = true,
                            showCheck = false,
                            onClick = { notesPreview = false },
                        )
                        FilterChip(
                            text = "Preview",
                            selected = notesPreview,
                            height = 32.dp,
                            sheetStyle = true,
                            showCheck = false,
                            onClick = { notesPreview = true },
                        )
                    }
                }
                Spacer(Modifier.height(10.dp))
                if (!notesPreview) {
                    Field(
                        value = draft.notes,
                        onChange = { draft = draft.copy(notes = it) },
                        placeholder = "Notes, links, or checklists…",
                        style = Type.body,
                        singleLine = false,
                        minLines = 5,
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "Supports **bold**, lists, [ ] checklists, and links.",
                        style = Type.meta,
                        color = c.muted,
                    )
                    if (draft.notesTooLong) {
                        LimitNote("Notes can be up to ${TaskLimits.NOTES_MAX} characters (these are ${draft.notes.trim().length}).")
                    }
                } else {
                    if (draft.notes.isBlank()) {
                        Text("Nothing to preview yet.", style = Type.body, color = c.muted)
                    } else {
                        MarkdownText(draft.notes, showLinkChips = true)
                    }
                }
            }

            // 5. Carry-forward note
            if (showSessionLog) {
                EditorCard(Modifier.bringIntoViewRequester(requesters.getValue(EditSection.SessionLog))) {
                    SheetLabel("Carry-forward note")
                    Field(
                        value = draft.sessionLog,
                        onChange = { draft = draft.copy(sessionLog = it) },
                        placeholder = "Notes to carry forward…",
                        style = Type.body,
                        singleLine = false,
                        minLines = 3,
                    )
                    if (draft.sessionLogTooLong) {
                        LimitNote("Notes can be up to ${TaskLimits.NOTES_MAX} characters (these are ${draft.sessionLog.trim().length}).")
                    }
                }
            } else {
                FilterChip(
                    text = "+ Add carry-forward note",
                    selected = false,
                    height = 36.dp,
                    sheetStyle = true,
                    onClick = { showSessionLog = true },
                )
            }

            // 6. Schedule & Dates
            EditorCard(Modifier.bringIntoViewRequester(requesters.getValue(EditSection.Dates))) {
                SheetLabel("Schedule & dates")

                DateRoleEditor(
                    label = "Aiming for",
                    date = draft.dueDate,
                    time = draft.dueTime,
                    quickDays = editQuickDays(),
                    onPickQuickDay = { d -> draft = draft.copy(dueDate = d) },
                    onPickDate = { pickingDateFor = DateRoleTarget.AimingFor },
                    onPickTime = { pickingTimeFor = DateRoleTarget.AimingFor },
                    onClear = { draft = draft.copy(dueDate = null, dueTime = null) },
                )

                HorizontalDivider(Modifier.padding(vertical = 12.dp), color = c.divider)

                DateRoleEditor(
                    label = "Deadline",
                    date = draft.deadlineDate,
                    time = draft.deadlineTime,
                    inheritedHint = if (facts?.deadlineInherited == true && draft.deadlineDate == null) {
                        "Inherits parent deadline (${facts.deadlinePoint?.displayDate()?.let { friendlyDay(it, true) } ?: ""}) unless set here."
                    } else {
                        null
                    },
                    onPickDate = { pickingDateFor = DateRoleTarget.Deadline },
                    onPickTime = { pickingTimeFor = DateRoleTarget.Deadline },
                    onClear = { draft = draft.copy(deadlineDate = null, deadlineTime = null) },
                )

                HorizontalDivider(Modifier.padding(vertical = 12.dp), color = c.divider)

                DateRoleEditor(
                    label = "Opens",
                    date = draft.availableFromDate,
                    time = draft.availableFromTime,
                    inheritedHint = if (facts?.opensInherited == true && draft.availableFromDate == null) {
                        "Inherits parent opening date unless set here."
                    } else {
                        null
                    },
                    onPickDate = { pickingDateFor = DateRoleTarget.Opens },
                    onPickTime = { pickingTimeFor = DateRoleTarget.Opens },
                    onClear = { draft = draft.copy(availableFromDate = null, availableFromTime = null) },
                )

                dateError?.let { LimitNote(it) }
            }

            // 7. Connections (Links)
            EditorCard(Modifier.bringIntoViewRequester(requesters.getValue(EditSection.Links))) {
                SheetLabel("Connections")

                val existingLinks = buildList {
                    draft.waitingOn.forEach { id -> add(Triple("Waiting on", id, 0)) }
                    draft.blocking.forEach { id -> add(Triple("Unlocks", id, 1)) }
                    draft.related.forEach { id -> add(Triple("Related", id, 2)) }
                }

                if (existingLinks.isEmpty()) {
                    Text("No linked tasks yet.", style = Type.meta, color = c.muted)
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        existingLinks.forEach { (roleLabel, id, kindIdx) ->
                            val linked = board.ws.task(id)
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .background(c.soft, RoundedCornerShape(14.dp))
                                    .padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(roleLabel.uppercase(), style = Type.section, color = c.muted)
                                    Text(
                                        linked?.title ?: "Task ($id)",
                                        style = Type.label,
                                        color = c.ink,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                IconBtn(
                                    icon = AppIcons.Close,
                                    label = "Remove link",
                                    onClick = {
                                        draft = when (kindIdx) {
                                            0 -> draft.copy(waitingOn = draft.waitingOn - id)
                                            1 -> draft.copy(blocking = draft.blocking - id)
                                            else -> draft.copy(related = draft.related - id)
                                        }
                                    },
                                    size = 16.dp,
                                    tint = c.muted,
                                )
                            }
                        }
                    }
                }

                Spacer(Modifier.height(12.dp))
                Segmented(listOf("Waiting on", "Blocks", "Related"), linkKind) { linkKind = it }
                Spacer(Modifier.height(10.dp))
                Field(linkQuery, { linkQuery = it }, "Search tasks to link…", Type.body)

                val excluded = remember(task.id, draft.waitingOn, draft.blocking, draft.related, linkKind) {
                    val existing = when (linkKind) {
                        0 -> draft.waitingOn
                        1 -> draft.blocking
                        else -> draft.related
                    }
                    (existing + task.id).toSet()
                }
                val candidates = remember(board, task.id, linkKind, linkQuery, excluded, draft.waitingOn, draft.blocking) {
                    val q = linkQuery.trim()
                    val kind = LinkKind.entries[linkKind]
                    board.ws.tasks
                        .filter { !it.isDone && it.id !in excluded && (q.isEmpty() || it.title.contains(q, ignoreCase = true)) }
                        .filter { !linkCandidateConflicts(board.ws, task.id, draft, kind, it.id) }
                        .sortedByDescending { it.updated_at }
                        .take(8)
                }

                Spacer(Modifier.height(10.dp))
                if (candidates.isEmpty()) {
                    Text("No matching open tasks.", style = Type.meta, color = c.muted)
                } else {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        candidates.forEach { candidate ->
                            FilterChip(
                                text = "+ ${candidate.title}",
                                selected = false,
                                height = 36.dp,
                                sheetStyle = true,
                                onClick = {
                                    draft = when (linkKind) {
                                        0 -> draft.copy(waitingOn = draft.waitingOn + candidate.id)
                                        1 -> draft.copy(blocking = draft.blocking + candidate.id)
                                        else -> draft.copy(related = draft.related + candidate.id)
                                    }
                                    linkQuery = ""
                                },
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(20.dp))
        }
    }

    pickingDateFor?.let { target ->
        val currentDate = when (target) {
            DateRoleTarget.AimingFor -> draft.dueDate
            DateRoleTarget.Deadline -> draft.deadlineDate
            DateRoleTarget.Opens -> draft.availableFromDate
        }
        com.atonal440.alongside.ui.components.DatePickerModal(
            initialDate = currentDate,
            onConfirm = { picked ->
                draft = when (target) {
                    DateRoleTarget.AimingFor -> draft.copy(dueDate = picked)
                    DateRoleTarget.Deadline -> draft.copy(deadlineDate = picked)
                    DateRoleTarget.Opens -> draft.copy(availableFromDate = picked)
                }
            },
            onDismiss = { pickingDateFor = null },
        )
    }

    pickingTimeFor?.let { target ->
        val currentTime = when (target) {
            DateRoleTarget.AimingFor -> draft.dueTime
            DateRoleTarget.Deadline -> draft.deadlineTime
            DateRoleTarget.Opens -> draft.availableFromTime
        }
        com.atonal440.alongside.ui.components.TimePickerModal(
            initialTime = currentTime,
            onConfirm = { picked ->
                draft = when (target) {
                    DateRoleTarget.AimingFor -> draft.copy(dueTime = picked)
                    DateRoleTarget.Deadline -> draft.copy(deadlineTime = picked)
                    DateRoleTarget.Opens -> draft.copy(availableFromTime = picked)
                }
            },
            onClear = {
                draft = when (target) {
                    DateRoleTarget.AimingFor -> draft.copy(dueTime = null)
                    DateRoleTarget.Deadline -> draft.copy(deadlineTime = null)
                    DateRoleTarget.Opens -> draft.copy(availableFromTime = null)
                }
            },
            onDismiss = { pickingTimeFor = null },
        )
    }

    if (confirmDiscard) {
        AlertDialog(
            onDismissRequest = { confirmDiscard = false },
            containerColor = c.surface,
            titleContentColor = c.ink,
            textContentColor = c.muted,
            shape = RoundedCornerShape(28.dp),
            title = { Text("Discard changes?", style = Type.sheetTitle) },
            text = { Text("Your edits to \"${task.title}\" haven't been saved yet.", style = Type.body) },
            confirmButton = {
                TextButton(onClick = { confirmDiscard = false }) {
                    Text("Keep editing", color = c.focusAccent)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDiscard = false; onDismiss() }) {
                    Text("Discard", color = c.urgentFg)
                }
            },
        )
    }
}

@Composable
private fun EditorCard(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = LocalColors.current.card,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(16.dp), content = content)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DateRoleEditor(
    label: String,
    date: LocalDate?,
    time: LocalTime?,
    quickDays: List<Pair<String, LocalDate>> = emptyList(),
    inheritedHint: String? = null,
    onPickQuickDay: ((LocalDate) -> Unit)? = null,
    onPickDate: () -> Unit,
    onPickTime: () -> Unit,
    onClear: () -> Unit,
) {
    val c = LocalColors.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(label, style = Type.rowTitle.copy(fontSize = 15.sp), color = c.ink, modifier = Modifier.weight(1f))
            if (date != null) {
                Surface(
                    onClick = onClear,
                    shape = CircleShape,
                    color = c.soft,
                ) {
                    Row(
                        Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(AppIcons.Close, null, Modifier.size(13.dp), tint = c.muted)
                        Text("Clear", style = Type.meta, color = c.muted)
                    }
                }
            }
        }

        if (quickDays.isNotEmpty() && onPickQuickDay != null) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                quickDays.forEach { (dayLabel, d) ->
                    FilterChip(
                        text = dayLabel,
                        selected = date == d,
                        height = 32.dp,
                        sheetStyle = true,
                        showCheck = false,
                        onClick = { onPickQuickDay(d) },
                    )
                }
            }
        }

        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                text = date?.let { friendlyDay(it, withDayNumber = true) } ?: "Pick a day",
                selected = date != null,
                height = 36.dp,
                sheetStyle = true,
                leading = { Icon(AppIcons.Calendar, null, Modifier.size(15.dp), tint = c.ink) },
                onClick = onPickDate,
            )
            if (date != null) {
                FilterChip(
                    text = time?.let(::formatEditTime) ?: "Add a time",
                    selected = time != null,
                    height = 36.dp,
                    sheetStyle = true,
                    showCheck = false,
                    leading = { Icon(AppIcons.Clock, null, Modifier.size(15.dp), tint = c.ink) },
                    onClick = onPickTime,
                )
            }
        }

        inheritedHint?.let {
            Text(it, style = Type.meta, color = c.muted)
        }
    }
}
