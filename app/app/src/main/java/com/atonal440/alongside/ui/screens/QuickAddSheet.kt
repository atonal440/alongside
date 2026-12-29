package com.atonal440.alongside.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.data.ai.ModelAvailability
import com.atonal440.alongside.data.ai.ModelOutcome
import com.atonal440.alongside.data.ai.OnDeviceQuickAdd
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.INBOX
import com.atonal440.alongside.domain.PlanningDraft
import com.atonal440.alongside.domain.QuickAddDraft
import com.atonal440.alongside.domain.QuickAddMarks
import com.atonal440.alongside.domain.QuickAddMarks.Name
import com.atonal440.alongside.domain.QuickAddParser
import com.atonal440.alongside.domain.Rhythm
import com.atonal440.alongside.domain.friendlyDay
import com.atonal440.alongside.domain.friendlyLocalTime
import com.atonal440.alongside.domain.recurrenceLabel
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.DatePickerModal
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.TimePickerModal
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.temporal.TemporalAdjusters

private fun quickDays(): List<Pair<String, LocalDate>> {
    val today = Clock.today()
    return listOf(
        "Today" to today,
        "Tomorrow" to today.plusDays(1),
        "Weekend" to today.with(TemporalAdjusters.nextOrSame(DayOfWeek.SATURDAY)),
        "Next week" to today.with(TemporalAdjusters.next(DayOfWeek.MONDAY)),
    )
}

/**
 * Single-sheet task capture backed by [QuickAddParser] and on-device Gemini Nano ([OnDeviceQuickAdd]).
 */
@Composable
fun QuickAddSheet(
    board: Board,
    initialProject: String?,
    quickAdd: OnDeviceQuickAdd,
    onCreate: (QuickAddDraft, onCreated: (String?) -> Unit) -> Unit,
    onUndoCreate: (String) -> Unit = {},
    onCreateProject: (String) -> String,
    onDismiss: () -> Unit,
    /** What the sheet starts filled in with. The keyboard then stays down, so all of it shows and can be saved at once. */
    initialDraft: QuickAddDraft? = null,
) {
    val scope = rememberCoroutineScope()
    var availability by remember { mutableStateOf<Pair<ModelAvailability, String?>?>(null) }
    var downloadLine by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) { availability = quickAdd.availability() }
    LaunchedEffect(availability?.first) {
        while (availability?.first == ModelAvailability.Downloading) {
            delay(3_000)
            availability = quickAdd.availability()
        }
    }

    QuickAddCanvas(
        board = board,
        initialProject = initialProject,
        availability = availability,
        downloadLine = downloadLine,
        onInterpret = { rest -> quickAdd.interpret(rest) },
        onDownload = {
            scope.launch {
                runCatching { quickAdd.download().collect { downloadLine = it } }.onFailure { downloadLine = it.message }
                availability = quickAdd.availability()
            }
        },
        onCreate = onCreate,
        onUndoCreate = onUndoCreate,
        onCreateProject = onCreateProject,
        onDismiss = onDismiss,
        initialDraft = initialDraft,
        autoFocus = initialDraft == null,
    )
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun QuickAddCanvas(
    board: Board,
    initialProject: String?,
    availability: Pair<ModelAvailability, String?>?,
    downloadLine: String?,
    onInterpret: suspend (String) -> ModelOutcome,
    onDownload: () -> Unit,
    onCreate: (QuickAddDraft, onCreated: (String?) -> Unit) -> Unit,
    onUndoCreate: (String) -> Unit,
    onCreateProject: (String) -> String,
    onDismiss: () -> Unit,
    initialDraft: QuickAddDraft? = null,
    autoFocus: Boolean = true,
) {
    val c = LocalColors.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val defaultProjectId = initialProject?.takeUnless { it == INBOX }

    var draft by remember {
        mutableStateOf(initialDraft ?: QuickAddDraft(projectId = defaultProjectId))
    }
    var phrase by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var thinking by remember { mutableStateOf(false) }
    var parseNote by remember { mutableStateOf<String?>(null) }
    var showNotes by remember { mutableStateOf(draft.notes.isNotBlank()) }
    var showKickoff by remember { mutableStateOf(draft.kickoff.isNotBlank()) }
    var showPlanning by remember { mutableStateOf(!draft.planning.isSameAs(PlanningDraft())) }
    var showOpens by remember { mutableStateOf(draft.availableFrom != null) }
    var showWaiting by remember { mutableStateOf(draft.waitingOn.isNotEmpty()) }
    var waitingQuery by remember { mutableStateOf("") }
    var pickingDueDate by remember { mutableStateOf(false) }
    var pickingDueTime by remember { mutableStateOf(false) }
    var pickingOpensDate by remember { mutableStateOf(false) }
    var lastAdded by remember { mutableStateOf<Pair<String, String?>?>(null) }

    val focusRequester = remember { FocusRequester() }
    LaunchedEffect(autoFocus) {
        if (autoFocus) runCatching { focusRequester.requestFocus() }
    }

    BackHandler(onBack = onDismiss)

    val activeProjects = remember(board.ws) { board.ws.projects.filter { !board.ws.isHidden(it.id) } }

    fun interpretPhrase() {
        val raw = phrase.trim()
        if (raw.isEmpty()) return
        // Marks come out first, so a tag or project name is never read as a date.
        val marks = QuickAddMarks.read(raw, activeProjects.map { Name(it.id, it.title) }, board.ws.tags.map { Name(it.id, it.title) })
        val marked = draft.applyMarks(marks, board.ws.tags)
        if (!marked.planning.isSameAs(PlanningDraft())) showPlanning = true
        if (marks.rest.isBlank()) {
            // Only marks: they add to what is already filled in.
            draft = marked
            phrase = ""
            parseNote = null
            return
        }
        val parsed = QuickAddParser.parse(marks.rest, LocalDateTime.now(Clock.zone))
        val updated = marked.applyParsed(parsed)
        draft = updated
        phrase = ""
        parseNote = if (parsed.approx) "Guessed schedule from phrasing — check date/time." else null

        if (availability?.first == ModelAvailability.Available && parsed.rest.isNotBlank()) {
            val titleAtStart = updated.title
            val notesAtStart = updated.notes
            val planAtStart = updated.plan
            thinking = true
            scope.launch {
                val outcome = onInterpret(parsed.rest)
                thinking = false
                outcome.fields?.let { fields ->
                    draft = draft.applyModel(fields, titleAtStart, notesAtStart, planAtStart)
                    if (draft.notes.isNotBlank()) showNotes = true
                } ?: outcome.error?.let { parseNote = it }
            }
        }
    }

    fun submit(keepOpen: Boolean = false) {
        // The first save after a cold start waits for the stored tasks to load, long enough for a second tap.
        if (!draft.canSave || saving) return
        saving = true
        val snapshot = draft
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        onCreate(snapshot) { createdId ->
            saving = false
            if (keepOpen) {
                lastAdded = snapshot.title.trim() to createdId
                draft = QuickAddDraft(projectId = defaultProjectId)
                phrase = ""
                parseNote = null
                showNotes = false
                showKickoff = false
                showPlanning = false
                showOpens = false
                showWaiting = false
                waitingQuery = ""
            } else {
                onDismiss()
            }
        }
    }

    val hasPlanning = !draft.planning.isSameAs(PlanningDraft())
    val openTasks = remember(board.ws.tasks) { board.ws.tasks.filter { !it.isDone } }
    val waitingMatches = remember(openTasks, waitingQuery, draft.waitingOn) {
        val q = waitingQuery.trim()
        openTasks
            .filter { it.id !in draft.waitingOn && (q.isEmpty() || it.title.contains(q, ignoreCase = true)) }
            .take(6)
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(c.ground)
            .statusBarsPadding()
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)),
    ) {
        // Top bar
        Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconBtn(AppIcons.Close, "Close", onClick = onDismiss)
            Spacer(Modifier.width(4.dp))
            Text(
                if (draft.recurrence != null) "New routine" else "New task",
                style = Type.sheetTitle,
                color = c.ink,
                modifier = Modifier.weight(1f),
            )
            if (thinking) {
                LoadingIndicator(Modifier.size(22.dp), color = c.focusAccent)
                Spacer(Modifier.width(8.dp))
            }
        }

        // Scrollable single-sheet form
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Optional lime confirmation pill when using "Add another"
            AnimatedVisibility(visible = lastAdded != null) {
                lastAdded?.let { (addedTitle, addedId) ->
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = c.limeContainer,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(AppIcons.Check, null, Modifier.size(16.dp), tint = c.onLimeContainer)
                            Text(
                                "Added “$addedTitle”",
                                style = Type.meta,
                                color = c.onLimeContainer,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (addedId != null) {
                                Text(
                                    "Undo",
                                    style = Type.label,
                                    color = c.onLimeContainer,
                                    modifier = Modifier.clickable {
                                        onUndoCreate(addedId)
                                        lastAdded = null
                                    },
                                )
                            }
                        }
                    }
                }
            }

            // Natural-language "Say it your way" bar (QuickAddParser + Gemini Nano)
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = c.card,
                border = BorderStroke(1.dp, c.line.copy(alpha = 0.5f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(AppIcons.Star, null, Modifier.size(16.dp), tint = c.focusAccent)
                        Text("SAY IT YOUR WAY", style = Type.section, color = c.muted, modifier = Modifier.weight(1f))
                        when (availability?.first) {
                            ModelAvailability.Available -> Text("Gemini Nano", style = Type.meta, color = c.focusAccent)
                            ModelAvailability.Downloadable -> Text(
                                "Download AI",
                                style = Type.meta,
                                color = c.focusAccent,
                                modifier = Modifier.clickable(onClick = onDownload),
                            )
                            ModelAvailability.Downloading -> Text(downloadLine ?: "Downloading…", style = Type.meta, color = c.muted)
                            else -> Unit
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.weight(1f)) {
                            if (phrase.isEmpty()) {
                                Text("e.g. call dentist friday 2pm @phone ~15m", style = Type.body, color = c.muted.copy(alpha = 0.7f))
                            }
                            BasicTextField(
                                value = phrase,
                                onValueChange = { phrase = it },
                                textStyle = Type.body.copy(color = c.ink),
                                cursorBrush = SolidColor(c.peach),
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(
                                    capitalization = KeyboardCapitalization.Sentences,
                                    imeAction = ImeAction.Go,
                                ),
                                keyboardActions = KeyboardActions(onGo = { interpretPhrase() }),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .then(if (draft.title.isEmpty()) Modifier.focusRequester(focusRequester) else Modifier),
                            )
                        }
                        if (phrase.isNotBlank()) {
                            FilterChip("Parse", selected = true, onClick = ::interpretPhrase)
                        }
                    }
                    parseNote?.let { Text(it, style = Type.meta, color = c.urgentFg) }
                }
            }

            // Title & Action/Plan type
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = c.card,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("TITLE", style = Type.section, color = c.muted)
                    Box(Modifier.fillMaxWidth()) {
                        if (draft.title.isEmpty()) {
                            Text("What needs doing?", style = Type.note, color = c.muted.copy(alpha = 0.65f))
                        }
                        BasicTextField(
                            value = draft.title,
                            onValueChange = { draft = draft.copy(title = it) },
                            textStyle = Type.note.copy(color = c.ink),
                            cursorBrush = SolidColor(c.peach),
                            keyboardOptions = KeyboardOptions(
                                capitalization = KeyboardCapitalization.Sentences,
                                imeAction = ImeAction.Done,
                            ),
                            keyboardActions = KeyboardActions(onDone = { if (draft.canSave) submit() }),
                            modifier = Modifier
                                .fillMaxWidth()
                                .then(if (draft.title.isNotEmpty()) Modifier.focusRequester(focusRequester) else Modifier),
                        )
                    }
                    if (draft.titleTooLong) {
                        Text("Title can be at most ${TaskLimits.TITLE_MAX} characters.", style = Type.meta, color = c.urgentFg)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip("Action", selected = !draft.plan, onClick = { draft = draft.copy(plan = false) })
                        FilterChip("Plan", selected = draft.plan, onClick = { draft = draft.copy(plan = true) })
                    }
                }
            }

            // Schedule (Date, Time, Repeat)
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = c.card,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("WHEN", style = Type.section, color = c.muted, modifier = Modifier.weight(1f))
                        if (draft.date != null || draft.time != null || draft.recurrence != null) {
                            Text(
                                "Clear",
                                style = Type.meta,
                                color = c.focusAccent,
                                modifier = Modifier.clickable { draft = draft.clearSchedule() },
                            )
                        }
                    }
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val days = remember { quickDays() }
                        days.forEach { (label, day) ->
                            FilterChip(
                                text = label,
                                selected = draft.date == day,
                                onClick = { draft = draft.withDate(if (draft.date == day) null else day) },
                            )
                        }
                        val customDate = draft.date?.takeIf { d -> days.none { it.second == d } }
                        FilterChip(
                            text = customDate?.let { friendlyDay(it, withDayNumber = true) } ?: "Pick date",
                            selected = customDate != null,
                            onClick = { pickingDueDate = true },
                        )
                        if (draft.date != null || draft.recurrence != null) {
                            FilterChip(
                                text = draft.time?.let(::friendlyLocalTime) ?: "Add time",
                                selected = draft.time != null,
                                onClick = { pickingDueTime = true },
                            )
                        }
                    }
                    if (draft.repeatAfter != null) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Rhythm.entries.forEach { rhythm ->
                                FilterChip(rhythm.label, selected = draft.recurrence == rhythm.rrule, onClick = { draft = draft.withRhythm(rhythm) })
                            }
                        }
                        Text(
                            if (draft.repeatsItself) "The task you started from is on ${friendlyDay(draft.repeatAfter!!, withDayNumber = true)} already. Pick a later day, or there will be two."
                            else "The task you started from stays as it is. The repeat makes the ones after it.",
                            style = Type.meta, color = if (draft.repeatsItself) c.urgentFg else c.muted,
                        )
                    }
                    draft.recurrence?.let { rule ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(AppIcons.Repeat, null, Modifier.size(15.dp), tint = c.focusAccent)
                            Text(
                                recurrenceLabel(rule) ?: rule,
                                style = Type.label,
                                color = c.focusAccent,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                "Remove repeat",
                                style = Type.meta,
                                color = c.muted,
                                modifier = Modifier.clickable { draft = draft.copy(recurrence = null) },
                            )
                        }
                    }
                }
            }

            if (draft.recurrence != null) {
                Surface(shape = RoundedCornerShape(22.dp), color = c.card, modifier = Modifier.fillMaxWidth()) {
                    Box(Modifier.padding(16.dp)) {
                        StepsEditor(draft.steps, draft.leadDays, draft.stepsProblem, { draft = draft.copy(steps = it) }, { draft = draft.copy(leadDays = it) })
                    }
                }
            }

            Surface(
                shape = RoundedCornerShape(22.dp),
                color = c.card,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("PROJECT", style = Type.section, color = c.muted)
                    ProjectField(board.ws, draft.projectId, onSelect = { draft = draft.copy(projectId = it) }, onCreateProject = onCreateProject)
                }
            }

            // Toggle chips for optional fields
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(
                    text = if (showPlanning || hasPlanning) "Priority, time, tags ✓" else "+ Priority, time, tags",
                    selected = showPlanning || hasPlanning,
                    onClick = { showPlanning = !showPlanning },
                )
                FilterChip(
                    text = if (showNotes) "Notes ✓" else "+ Notes",
                    selected = showNotes,
                    onClick = { showNotes = !showNotes },
                )
                FilterChip(
                    text = if (showKickoff) "Kickoff ✓" else "+ Kickoff",
                    selected = showKickoff,
                    onClick = { showKickoff = !showKickoff },
                )
                FilterChip(
                    text = draft.availableFrom?.let { "Opens ${friendlyDay(it, withDayNumber = true)}" } ?: "+ Opens",
                    selected = showOpens || draft.availableFrom != null,
                    onClick = {
                        if (draft.availableFrom != null) {
                            draft = draft.copy(availableFrom = null)
                            showOpens = false
                        } else {
                            showOpens = true
                            pickingOpensDate = true
                        }
                    },
                )
                if (openTasks.isNotEmpty() && draft.recurrence == null) {
                    FilterChip(
                        text = if (draft.waitingOn.isNotEmpty()) "Waiting (${draft.waitingOn.size})" else "+ Waiting on",
                        selected = showWaiting || draft.waitingOn.isNotEmpty(),
                        onClick = { showWaiting = !showWaiting },
                    )
                }
            }

            if (showPlanning || !draft.planning.isValid) {
                Surface(shape = RoundedCornerShape(22.dp), color = c.card, modifier = Modifier.fillMaxWidth()) {
                    Box(Modifier.padding(16.dp)) {
                        PlanningFields(draft.planning, board.ws) { draft = draft.copy(planning = it) }
                    }
                }
            }

            // Optional Notes
            if (showNotes) {
                OptionalTextCard(
                    label = "NOTES",
                    placeholder = "Anything future-you should remember…",
                    value = draft.notes,
                    onValueChange = { draft = draft.copy(notes = it) },
                    error = if (draft.notesTooLong) "Notes can be at most ${TaskLimits.NOTES_MAX} characters." else null,
                )
            }

            // Optional Kickoff note
            if (showKickoff) {
                OptionalTextCard(
                    label = "KICKOFF NOTE",
                    placeholder = "Where to start, what to open first…",
                    value = draft.kickoff,
                    onValueChange = { draft = draft.copy(kickoff = it) },
                    error = if (draft.kickoffTooLong) "Kickoff note can be at most ${TaskLimits.KICKOFF_MAX} characters." else null,
                )
            }

            // Optional Waiting on picker
            if (showWaiting && draft.recurrence == null) {
                Surface(
                    shape = RoundedCornerShape(22.dp),
                    color = c.card,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("WAITING ON", style = Type.section, color = c.muted)
                        if (draft.waitingOn.isNotEmpty()) {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                draft.waitingOn.forEach { id ->
                                    val label = board.ws.task(id)?.title ?: id
                                    FilterChip(
                                        text = "$label ×",
                                        selected = true,
                                        onClick = { draft = draft.toggleWaitingOn(id) },
                                    )
                                }
                            }
                        }
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .background(c.soft, RoundedCornerShape(14.dp))
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        ) {
                            if (waitingQuery.isEmpty()) {
                                Text("Filter open tasks…", style = Type.body, color = c.muted.copy(alpha = 0.7f))
                            }
                            BasicTextField(
                                value = waitingQuery,
                                onValueChange = { waitingQuery = it },
                                textStyle = Type.body.copy(color = c.ink),
                                cursorBrush = SolidColor(c.peach),
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        waitingMatches.forEach { task ->
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        draft = draft.toggleWaitingOn(task.id)
                                        waitingQuery = ""
                                    }
                                    .padding(vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(AppIcons.Plus, null, Modifier.size(16.dp), tint = c.muted)
                                Text(task.title, style = Type.body, color = c.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
        }

        // Bottom submit bar
        Surface(
            color = c.surface,
            tonalElevation = 2.dp,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = c.soft,
                    modifier = Modifier.clickable(enabled = draft.canSave && !saving) { submit(keepOpen = true) },
                ) {
                    Text(
                        "Add +",
                        style = Type.button,
                        color = if (draft.canSave) c.ink else c.muted.copy(alpha = 0.5f),
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                    )
                }
                PrimaryButton(
                    text = if (draft.recurrence != null) "Start routine" else "Add task",
                    onClick = { submit(keepOpen = false) },
                    enabled = draft.canSave && !saving,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }

    if (pickingDueDate) {
        DatePickerModal(
            initialDate = draft.date,
            onConfirm = { draft = draft.withDate(it) },
            onDismiss = { pickingDueDate = false },
        )
    }
    if (pickingDueTime) {
        TimePickerModal(
            initialTime = draft.time,
            onConfirm = { draft = draft.withTime(it) },
            onClear = { draft = draft.withTime(null) },
            onDismiss = { pickingDueTime = false },
        )
    }
    if (pickingOpensDate) {
        DatePickerModal(
            initialDate = draft.availableFrom,
            onConfirm = { draft = draft.copy(availableFrom = it) },
            onDismiss = { pickingOpensDate = false },
        )
    }
}

@Composable
private fun OptionalTextCard(
    label: String,
    placeholder: String,
    value: String,
    onValueChange: (String) -> Unit,
    error: String?,
) {
    val c = LocalColors.current
    Surface(
        shape = RoundedCornerShape(22.dp),
        color = c.card,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(label, style = Type.section, color = c.muted)
            Box(Modifier.fillMaxWidth().heightIn(min = 64.dp)) {
                if (value.isEmpty()) {
                    Text(placeholder, style = Type.body, color = c.muted.copy(alpha = 0.65f))
                }
                BasicTextField(
                    value = value,
                    onValueChange = onValueChange,
                    textStyle = Type.body.copy(color = c.ink),
                    cursorBrush = SolidColor(c.peach),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            error?.let { Text(it, style = Type.meta, color = c.urgentFg) }
        }
    }
}
