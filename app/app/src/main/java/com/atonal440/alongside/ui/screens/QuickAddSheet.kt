package com.atonal440.alongside.ui.screens

import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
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
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.data.ai.ModelAvailability
import com.atonal440.alongside.data.ai.ModelOutcome
import com.atonal440.alongside.data.ai.OnDeviceQuickAdd
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.INBOX
import com.atonal440.alongside.domain.QuickAddParser
import com.atonal440.alongside.domain.TapeDraft
import com.atonal440.alongside.domain.TapeLine
import com.atonal440.alongside.domain.friendlyDay
import com.atonal440.alongside.domain.recurrenceLabel
import com.atonal440.alongside.ui.components.AlongsideMark
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.ExpressiveBadge
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.ProjectDot
import com.atonal440.alongside.ui.components.pebblePath
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.time.temporal.TemporalAdjusters
import java.util.Locale

/** What the last "say it" run did, kept for the debug card so a misread can be judged on a real device. */
private class QuickAddRun(
    val parserMillis: Double,
    val spans: List<String>,
    val modelMillis: Long? = null,
    val attempts: Int = 0,
    val raw: String = "",
    val note: String? = null,
)

/** Snapshot of a task just filed from the capture canvas, backing the lime confirmation pill & Undo. */
internal data class FiledReceipt(
    val draft: TapeDraft,
    val taskId: String?,
    val destination: String,
)

private fun formatTime(time: LocalTime): String =
    DateTimeFormatter.ofPattern("h:mm a", Locale.getDefault()).format(time).lowercase(Locale.getDefault())

private fun quickDays(): List<Pair<String, LocalDate>> {
    val today = Clock.today()
    return listOf(
        "Today" to today,
        "Tomorrow" to today.plusDays(1),
        "Weekend" to today.with(TemporalAdjusters.nextOrSame(DayOfWeek.SATURDAY)),
        "Next week" to today.with(TemporalAdjusters.next(DayOfWeek.MONDAY)),
    )
}

private fun sectionBadge(line: TapeLine) = when (line) {
    TapeLine.What -> "WHAT"
    TapeLine.When -> "WHEN"
    TapeLine.Notes -> "NOTES"
    TapeLine.Project -> "PROJECT"
    TapeLine.Kickoff -> "KICKOFF"
    TapeLine.NotBefore -> "OPENS"
    TapeLine.Waiting -> "WAITING"
}

private fun sectionTitle(line: TapeLine) = when (line) {
    TapeLine.What -> "What"
    TapeLine.When -> "When"
    TapeLine.Notes -> "Notes"
    TapeLine.Project -> "Project"
    TapeLine.Kickoff -> "Kickoff note"
    TapeLine.NotBefore -> "Not before"
    TapeLine.Waiting -> "Waiting on"
}

private fun example(line: TapeLine) = when (line) {
    TapeLine.What -> "What needs doing? Say it your way…"
    TapeLine.When -> "e.g. friday at 5pm, or every 3 days"
    TapeLine.Kickoff -> "Where to start, what to open first…"
    TapeLine.NotBefore -> "e.g. next monday"
    TapeLine.Waiting -> "Search your open tasks…"
    else -> "Anything future-you should remember…"
}

/**
 * Full-screen Material 3 Expressive task capture.
 *
 * Presented directly on the app's lavender canvas rather than inside a swipe-to-dismiss modal
 * sheet, so pulling down to add a task can never collide with sheet dismissal or discard work.
 * Each answered section renders as a connected roundrect card inside a soft tray; earlier cards
 * gently collapse into scannable one-line summaries and expand inline on tap.
 */
@Composable
fun QuickAddSheet(
    board: Board,
    initialProject: String?,
    quickAdd: OnDeviceQuickAdd,
    onCreate: (TapeDraft, onCreated: (String?) -> Unit) -> Unit,
    onUndoCreate: (String) -> Unit = {},
    onDismiss: () -> Unit,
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
        onDismiss = onDismiss,
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun QuickAddCanvas(
    board: Board,
    initialProject: String?,
    availability: Pair<ModelAvailability, String?>?,
    downloadLine: String?,
    onInterpret: suspend (String) -> ModelOutcome,
    onDownload: () -> Unit,
    onCreate: (TapeDraft, onCreated: (String?) -> Unit) -> Unit,
    onUndoCreate: (String) -> Unit,
    onDismiss: () -> Unit,
    initialDraft: TapeDraft = TapeDraft(),
    initialExpanded: TapeLine? = initialDraft.printed.lastOrNull(),
    initialFiled: FiledReceipt? = null,
    autoFocus: Boolean = true,
) {
    val c = LocalColors.current
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val density = LocalDensity.current
    val presetProject = initialProject?.takeIf { it != INBOX }
    val projects = remember(board) { board.ws.projects.filter { it.isActive } }

    var draft by remember { mutableStateOf(initialDraft) }
    var expandedLine by remember { mutableStateOf(initialExpanded) }
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var whenMissed by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf<TapeLine?>(null) }
    var debug by remember { mutableStateOf(false) }
    var run by remember { mutableStateOf<QuickAddRun?>(null) }
    var filed by remember { mutableStateOf(initialFiled) }
    var filedCount by remember { mutableIntStateOf(if (initialFiled != null) 1 else 0) }
    var confirmDiscard by remember { mutableStateOf(false) }
    // Bumped whenever the draft a model run was started for goes away (filed, cleared, replaced), so a late reply is dropped.
    var modelRun by remember { mutableIntStateOf(0) }

    fun dropPendingModelRun() {
        modelRun += 1
        busy = false
    }

    // Pull-to-add displacement (downward rubber-band) and filing lift animation (upward flight).
    val pullPx = remember { Animatable(0f) }
    val flyProgress = remember { Animatable(0f) }
    var committing by remember { mutableStateOf(false) }
    val commitThresholdPx = with(density) { 80.dp.toPx() }
    val stackScroll = rememberScrollState()

    val hasUnsavedWork = draft.printed.isNotEmpty() || input.isNotBlank()

    fun requestClose() {
        if (hasUnsavedWork && !committing) confirmDiscard = true else onDismiss()
    }

    BackHandler { requestClose() }

    // Automatically focus/expand the newest printed section and scroll it smoothly into view.
    var seenPrinted by remember { mutableStateOf(initialDraft.printed) }
    LaunchedEffect(draft.printed) {
        val added = draft.printed.firstOrNull { it !in seenPrinted }
        seenPrinted = draft.printed
        if (draft.printed.isEmpty()) {
            expandedLine = null
        } else if (added != null) {
            expandedLine = added
            withFrameNanos { }
            stackScroll.animateScrollTo(stackScroll.maxValue)
        } else if (expandedLine != null && expandedLine !in draft.printed) {
            expandedLine = draft.printed.lastOrNull()
        }
    }

    val active = asking ?: draft.pending(hasProjects = projects.isNotEmpty())

    fun destinationLabel(d: TapeDraft): String = when {
        d.recurrence != null -> "Added to Routines"
        d.projectId != null -> "Filed under ${board.ws.project(d.projectId)?.title ?: "project"}"
        else -> "Added to Inbox"
    }

    fun sayWhat(text: String) {
        filed = null
        val t0 = System.nanoTime()
        val parsed = QuickAddParser.parse(text)
        val parserMillis = (System.nanoTime() - t0) / 1_000_000.0
        var next = TapeDraft().printWhat(parsed)
        if (presetProject != null) next = next.printProject(presetProject)
        draft = next
        input = ""
        val spans = parsed.spans.map { "${it.kind}: ${it.text}" }
        val ready = availability?.first == ModelAvailability.Available
        if (parsed.rest.isBlank() || !ready) {
            val note = if (parsed.rest.isBlank()) "Nothing left for the model." else "On-device model not ready; the parser filled what it could."
            run = QuickAddRun(parserMillis, spans, note = note)
            return
        }
        run = QuickAddRun(parserMillis, spans, note = "Asking the model…")
        busy = true
        val titleAtStart = next.title
        val notesAtStart = next.notes
        val planAtStart = next.plan
        val runId = ++modelRun
        scope.launch {
            val outcome = onInterpret(parsed.rest)
            if (runId != modelRun) return@launch
            outcome.fields?.let { draft = draft.withModel(it, titleAtStart, notesAtStart, planAtStart) }
            run = QuickAddRun(parserMillis, spans, outcome.millis, outcome.attempts, outcome.raw, outcome.error)
            busy = false
        }
    }

    fun submit() {
        val text = input.trim()
        if (text.isEmpty() || busy) return
        filed = null
        when (active) {
            TapeLine.What -> sayWhat(text)
            TapeLine.Kickoff -> { draft = draft.printKickoff(text); input = ""; asking = null }
            TapeLine.NotBefore -> {
                val next = draft.printNotBefore(QuickAddParser.parse(text))
                whenMissed = next == draft
                if (!whenMissed) { draft = next; input = ""; asking = null }
            }
            TapeLine.When -> {
                val next = draft.printWhen(QuickAddParser.parse(text))
                whenMissed = next == draft
                if (!whenMissed) { draft = next; input = ""; asking = null }
            }
            TapeLine.Notes -> { draft = draft.printNotes(text); input = ""; asking = null }
            else -> Unit
        }
    }

    val spatialSpring = MaterialTheme.motionScheme.defaultSpatialSpec<Float>()

    fun springBack() {
        scope.launch { pullPx.animateTo(0f, spatialSpring) }
    }

    fun commitTask(closeAfter: Boolean = false) {
        if (!draft.canTear || committing) return
        val snapshot = draft
        val destination = destinationLabel(snapshot)
        committing = true
        // What is filed is what the cards show now; a model reply still on its way is for this draft, not the next.
        dropPendingModelRun()
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        // Create first, outside the animation: the create runs in the view model, so closing the canvas mid-flight
        // (which cancels this composable's scope) can't drop the task.
        val receipt = FiledReceipt(snapshot, taskId = null, destination = destination)
        var createdId: String? = null
        onCreate(snapshot) { id ->
            createdId = id
            if (filed === receipt) filed = receipt.copy(taskId = id)
        }
        scope.launch {
            pullPx.animateTo(0f, tween(90))
            flyProgress.animateTo(1f, tween(240))
            filed = createdId?.let { receipt.copy(taskId = it) } ?: receipt
            filedCount += 1
            if (closeAfter) {
                onDismiss()
                return@launch
            }
            draft = TapeDraft()
            input = ""
            asking = null
            whenMissed = false
            expandedLine = null
            flyProgress.snapTo(0f)
            committing = false
        }
    }

    fun undoFiled(receipt: FiledReceipt) {
        receipt.taskId?.let(onUndoCreate)
        dropPendingModelRun()
        filed = null
        filedCount = (filedCount - 1).coerceAtLeast(0)
        draft = receipt.draft
        expandedLine = receipt.draft.printed.lastOrNull()
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
    }

    fun applyPullDelta(rawDy: Float) {
        if (!draft.canTear || committing) return
        val current = pullPx.value
        val resistance = if (current > commitThresholdPx) 0.24f else 0.62f
        val next = (current + rawDy * resistance).coerceIn(0f, commitThresholdPx * 1.55f)
        scope.launch { pullPx.snapTo(next) }
    }

    fun releasePull() {
        if (committing) return
        if (draft.canTear && pullPx.value >= commitThresholdPx) commitTask() else springBack()
    }

    // Pulling downward on the stack itself when scrolled to the top (or when it doesn't overflow)
    // feeds directly into the safe pull-to-add gesture — never dismissing the screen!
    val stackPullConnection = remember(draft.canTear, committing) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && pullPx.value > 0f && available.y < 0f) {
                    val consume = available.y.coerceAtLeast(-pullPx.value)
                    scope.launch { pullPx.snapTo((pullPx.value + consume).coerceAtLeast(0f)) }
                    return Offset(0f, consume)
                }
                return Offset.Zero
            }

            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && draft.canTear && !committing && available.y > 0f && stackScroll.value == 0) {
                    applyPullDelta(available.y)
                    return Offset(0f, available.y)
                }
                return Offset.Zero
            }

            override suspend fun onPreFling(available: Velocity): Velocity {
                if (pullPx.value > 0f) {
                    releasePull()
                    return available
                }
                return Velocity.Zero
            }
        }
    }

    val candidates = remember(board, input, active, draft.waitingOn) {
        if (active != TapeLine.Waiting) {
            emptyList()
        } else {
            board.ws.tasks
                .filter { it.status == "pending" && it.id !in draft.waitingOn && it.title.contains(input.trim(), ignoreCase = true) }
                .sortedByDescending { it.updated_at }
                .take(12)
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(c.ground)
            .statusBarsPadding(),
    ) {
        TopCaptureBar(
            filedCount = filedCount,
            hasDraft = draft.printed.isNotEmpty(),
            debug = debug,
            onClose = ::requestClose,
            onDone = onDismiss,
            onReset = {
                dropPendingModelRun()
                draft = TapeDraft()
                input = ""
                asking = null
                whenMissed = false
                expandedLine = null
            },
            onToggleDebug = { debug = !debug },
        )

        // Open, calm capture stage: cards anchor gracefully above the composer and grow upward.
        Box(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
        ) {
            // Empty / post-file stage
            androidx.compose.animation.AnimatedVisibility(
                visible = draft.printed.isEmpty(),
                enter = fadeIn(MaterialTheme.motionScheme.defaultEffectsSpec()),
                exit = fadeOut(MaterialTheme.motionScheme.fastEffectsSpec()),
                modifier = Modifier.fillMaxSize(),
            ) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    val receipt = filed
                    if (receipt != null) {
                        FiledSuccessStage(
                            receipt = receipt,
                            board = board,
                            onUndo = { undoFiled(receipt) },
                        )
                    } else {
                        EmptyCaptureStage(presetProjectName = presetProject?.let { board.ws.project(it)?.title })
                    }
                }
            }

            // Active connected roundrect card stack
            if (draft.printed.isNotEmpty()) {
                val pullFraction = (pullPx.value / commitThresholdPx).coerceIn(0f, 1f)
                val fly = flyProgress.value
                Box(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .padding(bottom = 14.dp)
                        .graphicsLayer {
                            translationY = pullPx.value - fly * 170f
                            rotationZ = (pullFraction * 1.4f) - (fly * 4.2f)
                            val s = 1f - fly * 0.06f
                            scaleX = s
                            scaleY = s
                            alpha = 1f - fly
                        }
                        .nestedScroll(stackPullConnection),
                ) {
                    // Playful peeking Alongside pebble mark sitting on the top-right shoulder of the tray.
                    AlongsideMark(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(end = 18.dp)
                            .size(36.dp)
                            .graphicsLayer {
                                translationY = (-20.dp.toPx()) + pullFraction * 6.dp.toPx()
                                rotationZ = 6f - pullFraction * 10f
                            },
                    )

                    // Soft lavender tray holding the connected roundrect stack + pull-or-tap add bar.
                    val itemsCount = draft.printed.size + (if (debug && run != null) 1 else 0) + (if (draft.canTear) 1 else 0)
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(28.dp))
                            .background(c.soft)
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Column(
                            Modifier
                                .weight(1f, fill = false)
                                .fillMaxWidth()
                                .verticalScroll(stackScroll),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            draft.printed.forEachIndexed { index, line ->
                                key(line) {
                                    val shape = connectedCardShape(index, itemsCount)
                                    val expanded = expandedLine == line || draft.printed.size == 1
                                    val startVisible = remember(line) { line in initialDraft.printed }
                                    PrintedSection(startVisible = startVisible) {
                                        ConnectedSectionCard(
                                            line = line,
                                            draft = draft,
                                            board = board,
                                            busy = busy,
                                            expanded = expanded,
                                            canCollapse = draft.printed.size > 1,
                                            shape = shape,
                                            onExpand = { expandedLine = line },
                                            onCollapse = { expandedLine = null },
                                            onChange = { draft = it },
                                            onRemove = if (line == TapeLine.What) null else ({ draft = draft.remove(line) }),
                                            onAddAnotherWaiting = { if (input.isBlank()) asking = TapeLine.Waiting },
                                        )
                                    }
                                }
                            }
                            if (debug) {
                                run?.let { r ->
                                    val debugIndex = draft.printed.size
                                    DebugConnectedCard(r, connectedCardShape(debugIndex, itemsCount))
                                }
                            }
                        }

                        if (draft.canTear) {
                            PullOrTapAddBar(
                                pullFraction = pullFraction,
                                armed = pullPx.value >= commitThresholdPx,
                                shape = connectedCardShape(itemsCount - 1, itemsCount),
                                onPullDelta = ::applyPullDelta,
                                onRelease = ::releasePull,
                                onCancel = ::springBack,
                                onTapAdd = { commitTask() },
                            )
                        }
                    }
                }
            }
        }

        // Elevated M3 Expressive bottom composer dock.
        ComposerDock(
            active = active,
            draft = draft,
            filedCount = filedCount,
            input = input,
            onInput = {
                if (filed != null && it.isNotEmpty()) filed = null
                input = it
                whenMissed = false
            },
            onSubmit = ::submit,
            onSkip = {
                active?.let {
                    if (asking != null) asking = null else draft = draft.skip(it)
                    input = ""
                    whenMissed = false
                }
            },
            onQuickDate = { date ->
                filed = null
                draft = draft.copy(date = date, approx = false).let { base ->
                    if (TapeLine.When in base.printed) base else base.copy(printed = base.printed + TapeLine.When, skipped = base.skipped - TapeLine.When)
                }
                asking = null
                input = ""
            },
            projects = projects,
            onProject = {
                draft = draft.printProject(it)
                asking = null
            },
            candidates = candidates,
            onWaiting = { id ->
                draft = draft.printWaiting(id)
                asking = null
                input = ""
            },
            onAsk = { line ->
                asking = line
                input = ""
                whenMissed = false
            },
            offered = draft.offered(hasProjects = projects.isNotEmpty()).filter { it != active },
            missed = whenMissed,
            busy = busy,
            availability = availability,
            downloadLine = downloadLine,
            onDownload = onDownload,
            autoFocus = autoFocus,
        )
    }

    if (confirmDiscard) {
        AlertDialog(
            onDismissRequest = { confirmDiscard = false },
            containerColor = c.surface,
            titleContentColor = c.ink,
            textContentColor = c.muted,
            shape = RoundedCornerShape(28.dp),
            title = { Text("Keep this task?", style = Type.sheetTitle) },
            text = {
                Text(
                    if (draft.canTear) {
                        "\"${draft.title.trim()}\" hasn't been added yet."
                    } else {
                        "You have unfinished text in the composer."
                    },
                    style = Type.body,
                )
            },
            confirmButton = {
                if (draft.canTear) {
                    PrimaryButton(
                        text = "Add task",
                        icon = AppIcons.Check,
                        onClick = {
                            confirmDiscard = false
                            commitTask(closeAfter = true)
                        },
                        modifier = Modifier.height(44.dp),
                    )
                } else {
                    TextButton(onClick = { confirmDiscard = false }) { Text("Keep editing", color = c.focusAccent) }
                }
            },
            dismissButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (draft.canTear) {
                        TextButton(onClick = { confirmDiscard = false }) { Text("Keep editing", color = c.ink) }
                    }
                    TextButton(onClick = { confirmDiscard = false; onDismiss() }) {
                        Text("Discard", color = c.urgentFg)
                    }
                }
            },
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TopCaptureBar(
    filedCount: Int,
    hasDraft: Boolean,
    debug: Boolean,
    onClose: () -> Unit,
    onDone: () -> Unit,
    onReset: () -> Unit,
    onToggleDebug: () -> Unit,
) {
    val c = LocalColors.current
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = 12.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        IconBtn(AppIcons.Close, "Close", onClose, tonal = true)
        Box(
            Modifier
                .weight(1f)
                .combinedClickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = {},
                    onLongClick = onToggleDebug,
                    onLongClickLabel = if (debug) "Hide parser debug info" else "Show parser debug info",
                ),
            contentAlignment = Alignment.CenterStart,
        ) {
            Text(
                if (debug) "New task · debug" else "New task",
                style = Type.rowTitle,
                color = c.muted,
            )
        }
        when {
            hasDraft -> {
                Surface(
                    onClick = onReset,
                    shape = CircleShape,
                    color = c.soft,
                    contentColor = c.muted,
                ) {
                    Text(
                        "Clear",
                        style = Type.label,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                    )
                }
            }
            filedCount > 0 -> {
                Surface(
                    onClick = onDone,
                    shape = CircleShape,
                    color = c.ink,
                    contentColor = c.surface,
                ) {
                    Text(
                        "Done",
                        style = Type.label,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun EmptyCaptureStage(presetProjectName: String?) {
    val c = LocalColors.current
    Column(
        Modifier.padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(contentAlignment = Alignment.Center) {
            ExpressiveBadge(MaterialShapes.SoftBurst, c.soft, size = 76.dp) {
                AlongsideMark(Modifier.size(42.dp))
            }
        }
        Text(
            "Say it however it comes.",
            style = Type.sheetTitle,
            color = c.ink,
        )
        Text(
            if (presetProjectName != null) {
                "Dates, times and repeats split out automatically, filed under $presetProjectName."
            } else {
                "Dates, times and repeats split out into cards you can tap to tweak before adding."
            },
            style = Type.body,
            color = c.muted,
            modifier = Modifier.widthIn(max = 290.dp),
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
        )
    }
}

/**
 * Post-add celebration stage inspired by Screen 4: a softly tilted ghost of the just-filed stack
 * above a vibrant electric-lime confirmation pill with instant Undo.
 */
@Composable
private fun FiledSuccessStage(
    receipt: FiledReceipt,
    board: Board,
    onUndo: () -> Unit,
) {
    val c = LocalColors.current
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        // Playful tilted mini-snapshot of what was just filed.
        val lines = receipt.draft.printed
        Column(
            Modifier
                .fillMaxWidth()
                .graphicsLayer { rotationZ = -2.2f }
                .clip(RoundedCornerShape(26.dp))
                .background(c.soft)
                .padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            lines.forEachIndexed { idx, line ->
                val isKickoff = line == TapeLine.Kickoff
                val shape = connectedCardShape(idx, lines.size)
                val summary = sectionSummary(line, receipt.draft, board)
                if (isKickoff) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(shape)
                            .background(c.noteBg)
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(AppIcons.Flag, null, Modifier.size(13.dp), tint = c.noteAccent)
                            Text("KICKOFF NOTE", style = Type.section, color = c.noteAccent)
                        }
                        Text(summary, style = Type.rowTitle, color = c.noteFg, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                } else {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(shape)
                            .background(c.card)
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(
                            sectionBadge(line),
                            style = Type.section,
                            color = c.muted,
                            modifier = Modifier.width(66.dp),
                        )
                        Text(
                            summary,
                            style = Type.rowTitle,
                            color = c.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }

        // Electric-lime confirmation pill with AlongsideMark & Undo.
        Surface(
            shape = CircleShape,
            color = c.limeContainer,
            contentColor = c.onLimeContainer,
            shadowElevation = 2.dp,
        ) {
            Row(
                Modifier.padding(start = 12.dp, end = 16.dp, top = 10.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                AlongsideMark(Modifier.size(24.dp))
                Text(receipt.destination, style = Type.label.copy(fontWeight = FontWeight.Bold), color = c.onLimeContainer)
                if (receipt.taskId != null) {
                    Text(
                        "Undo",
                        style = Type.label.copy(
                            fontWeight = FontWeight.Bold,
                            textDecoration = TextDecoration.Underline,
                        ),
                        color = c.onLimeContainer,
                        modifier = Modifier
                            .clip(CircleShape)
                            .clickable(role = Role.Button, onClick = onUndo)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
        }
    }
}

/** M3 Expressive connected card shape: generous 20dp outer corners, tight 8dp inner corners. */
private fun connectedCardShape(index: Int, count: Int, outer: Dp = 20.dp, inner: Dp = 8.dp): RoundedCornerShape {
    val top = if (index == 0) outer else inner
    val bottom = if (index == count - 1) outer else inner
    return RoundedCornerShape(topStart = top, topEnd = top, bottomStart = bottom, bottomEnd = bottom)
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun PrintedSection(startVisible: Boolean = false, content: @Composable () -> Unit) {
    val state = remember { MutableTransitionState(startVisible).apply { targetState = true } }
    AnimatedVisibility(
        state,
        enter = fadeIn(MaterialTheme.motionScheme.fastEffectsSpec()) +
            slideInVertically(MaterialTheme.motionScheme.defaultSpatialSpec()) { it / 3 } +
            expandVertically(MaterialTheme.motionScheme.defaultSpatialSpec()),
    ) { content() }
}

private fun sectionSummary(line: TapeLine, draft: TapeDraft, board: Board): String = when (line) {
    TapeLine.What -> draft.title.ifBlank { "Untitled task" }
    TapeLine.When -> buildList {
        draft.date?.let { add(friendlyDay(it, withDayNumber = true)) }
        draft.time?.let { add(formatTime(it)) }
        draft.recurrence?.let { recurrenceLabel(it)?.let(::add) }
    }.joinToString(" · ").ifEmpty { "Pick a day" }
    TapeLine.Notes -> draft.notes.ifBlank { "Empty note" }
    TapeLine.Project -> draft.projectId?.let { board.ws.project(it)?.title } ?: "Inbox"
    TapeLine.Kickoff -> draft.kickoff.ifBlank { "Kickoff note" }
    TapeLine.NotBefore -> draft.availableFrom?.let { "Opens ${friendlyDay(it, withDayNumber = true)}" } ?: "Not before…"
    TapeLine.Waiting -> when (draft.waitingOn.size) {
        0 -> "Nothing yet"
        1 -> board.ws.task(draft.waitingOn.first())?.title ?: "1 task"
        else -> "${board.ws.task(draft.waitingOn.first())?.title ?: "1 task"} +${draft.waitingOn.size - 1}"
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ConnectedSectionCard(
    line: TapeLine,
    draft: TapeDraft,
    board: Board,
    busy: Boolean,
    expanded: Boolean,
    canCollapse: Boolean,
    shape: RoundedCornerShape,
    onExpand: () -> Unit,
    onCollapse: () -> Unit,
    onChange: (TapeDraft) -> Unit,
    onRemove: (() -> Unit)?,
    onAddAnotherWaiting: () -> Unit,
) {
    val c = LocalColors.current
    val isKickoff = line == TapeLine.Kickoff
    val cardBg = if (isKickoff) c.noteBg else c.card
    val spatial = MaterialTheme.motionScheme.defaultSpatialSpec<androidx.compose.ui.unit.IntSize>()

    Surface(
        shape = shape,
        color = cardBg,
        modifier = Modifier
            .fillMaxWidth()
            .animateContentSize(animationSpec = spatial),
    ) {
        if (!expanded) {
            CollapsedSectionRow(
                line = line,
                summary = sectionSummary(line, draft, board),
                isKickoff = isKickoff,
                projectColorId = if (line == TapeLine.Project) draft.projectId else null,
                onClick = onExpand,
            )
        } else {
            Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 12.dp, top = 12.dp, bottom = 14.dp)) {
                // Header row for expanded card (omitted on What when it's the sole hero card for clean Screen 1 focus).
                if (line != TapeLine.What || canCollapse) {
                    Row(
                        Modifier.fillMaxWidth().padding(bottom = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (isKickoff) {
                            ExpressiveBadge(MaterialShapes.Gem, c.peach.copy(alpha = 0.24f), size = 26.dp) {
                                Icon(AppIcons.Flag, null, Modifier.size(13.dp), tint = c.noteAccent)
                            }
                        }
                        Text(
                            sectionTitle(line).uppercase(),
                            style = Type.section,
                            color = if (isKickoff) c.noteAccent else c.muted,
                            modifier = Modifier.weight(1f),
                        )
                        if (canCollapse) {
                            Box(
                                Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .clickable(role = Role.Button, onClick = onCollapse)
                                    .semantics { contentDescription = "Collapse ${sectionTitle(line)}" },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    AppIcons.ChevronRight,
                                    null,
                                    Modifier.size(15.dp).rotate(-90f),
                                    tint = if (isKickoff) c.noteMuted else c.muted,
                                )
                            }
                        }
                        if (onRemove != null) {
                            Box(
                                Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .clickable(role = Role.Button, onClick = onRemove)
                                    .semantics { contentDescription = "Remove ${sectionTitle(line)}" },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    AppIcons.Close,
                                    null,
                                    Modifier.size(15.dp),
                                    tint = if (isKickoff) c.noteMuted else c.muted,
                                )
                            }
                        }
                    }
                }

                when (line) {
                    TapeLine.What -> WhatCardContent(draft, board, busy, onChange)
                    TapeLine.When -> WhenCardContent(draft, onChange)
                    TapeLine.Notes -> NotesCardContent(draft, onChange)
                    TapeLine.Project -> ProjectCardContent(draft, board, onChange)
                    TapeLine.Kickoff -> KickoffCardContent(draft, onChange)
                    TapeLine.NotBefore -> NotBeforeCardContent(draft, onChange)
                    TapeLine.Waiting -> WaitingCardContent(draft, board, onChange, onAddAnotherWaiting)
                }
            }
        }
    }
}

@Composable
private fun CollapsedSectionRow(
    line: TapeLine,
    summary: String,
    isKickoff: Boolean,
    projectColorId: String?,
    onClick: () -> Unit,
) {
    val c = LocalColors.current
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            sectionBadge(line),
            style = Type.section,
            color = if (isKickoff) c.noteAccent else c.muted,
            modifier = Modifier.width(66.dp),
        )
        if (projectColorId != null) {
            ProjectDot(projectColorId, 9.dp)
        }
        Text(
            summary,
            style = Type.rowTitle.copy(fontSize = 15.sp, lineHeight = 20.sp),
            color = if (isKickoff) c.noteFg else c.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Icon(
            AppIcons.ChevronRight,
            null,
            Modifier.size(15.dp).rotate(90f),
            tint = if (isKickoff) c.noteMuted else c.muted,
        )
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun WhatCardContent(draft: TapeDraft, board: Board, busy: Boolean, onChange: (TapeDraft) -> Unit) {
    val c = LocalColors.current
    val project = draft.projectId?.let { board.ws.project(it) }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            // Dashed pebble outline signifying an uncompleted draft task.
            Canvas(Modifier.padding(top = 6.dp).size(22.dp)) {
                drawPath(
                    pebblePath(size),
                    color = c.muted.copy(alpha = 0.65f),
                    style = Stroke(width = 2.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(9f, 7f))),
                )
            }
            Box(Modifier.weight(1f)) {
                InlinePlainField(
                    value = draft.title,
                    onValueChange = { onChange(draft.copy(title = it)) },
                    placeholder = "Task title",
                    style = Type.rowTitle.copy(fontSize = 19.sp, lineHeight = 24.sp),
                    color = c.ink,
                )
            }
        }
        if (draft.titleTooLong) {
            LimitNote("Titles can be up to ${TaskLimits.TITLE_MAX} characters (this one is ${draft.title.trim().length}).")
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            FilterChip(
                "Action",
                selected = !draft.plan,
                height = 34.dp,
                sheetStyle = true,
                showCheck = false,
                onClick = { onChange(draft.copy(plan = false)) },
            )
            FilterChip(
                "Plan",
                selected = draft.plan,
                height = 34.dp,
                sheetStyle = true,
                showCheck = false,
                onClick = { onChange(draft.copy(plan = true)) },
            )
            if (project != null) {
                Surface(shape = CircleShape, color = c.soft) {
                    Row(
                        Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        ProjectDot(project.id, 8.dp)
                        Text(project.title, style = Type.tag, color = c.ink)
                    }
                }
            }
            if (busy) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(start = 2.dp),
                ) {
                    LoadingIndicator(modifier = Modifier.size(18.dp), color = c.focusAccent)
                    Text("Gemini Nano…", style = Type.meta, color = c.muted)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun WhenCardContent(draft: TapeDraft, onChange: (TapeDraft) -> Unit) {
    val c = LocalColors.current
    val locale = LocalConfiguration.current.locales[0] ?: Locale.US
    var datePicker by remember { mutableStateOf(false) }
    var timePicker by remember { mutableStateOf(false) }
    val today = Clock.today()
    val selected = draft.date

    // 6-day quick calendar strip anchored at today (or starting at selected if it's slightly ahead).
    val stripStart = remember(today, selected) {
        if (selected != null && selected.isAfter(today.plusDays(5))) selected.minusDays(1) else today
    }
    val stripDays = remember(stripStart) { (0L..5L).map { stripStart.plusDays(it) } }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        // Tactile 6-day calendar strip (inspired by Screen 2).
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            stripDays.forEach { day ->
                val isSelected = selected == day
                val isToday = day == today
                val bg by animateColorAsState(
                    targetValue = when {
                        isSelected && isToday -> c.peach
                        isSelected -> c.lime
                        else -> Color.Transparent
                    },
                    animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
                    label = "dayBg",
                )
                val fg = when {
                    isSelected && isToday -> c.onPeach
                    isSelected -> c.onLimeContainer
                    else -> c.ink
                }
                val dayName = day.dayOfWeek.getDisplayName(TextStyle.SHORT, locale).uppercase(locale)
                Column(
                    Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(14.dp))
                        .background(bg)
                        .clickable(role = Role.Button) { onChange(draft.withDate(day)) }
                        .padding(vertical = 8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        dayName,
                        style = Type.tag.copy(fontSize = 10.sp, lineHeight = 12.sp),
                        color = if (isSelected) fg.copy(alpha = 0.85f) else c.muted,
                    )
                    Text(
                        day.dayOfMonth.toString(),
                        style = Type.rowTitle.copy(fontSize = 16.sp, lineHeight = 20.sp),
                        color = fg,
                    )
                }
            }
        }

        // Secondary controls: time, full calendar picker, and parsed repeat rule.
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(
                draft.time?.let(::formatTime) ?: "Add a time",
                selected = draft.time != null,
                height = 34.dp,
                sheetStyle = true,
                showCheck = false,
                onClick = { timePicker = true },
            )
            FilterChip(
                if (selected != null && selected !in stripDays) friendlyDay(selected, withDayNumber = true) else "Calendar…",
                selected = selected != null && selected !in stripDays,
                height = 34.dp,
                sheetStyle = true,
                showCheck = false,
                leading = { Icon(AppIcons.Calendar, null, Modifier.size(14.dp)) },
                onClick = { datePicker = true },
            )
            draft.recurrence?.let { rule ->
                ReadOnlyChip(recurrenceLabel(rule) ?: "Repeats", "Repeats ${recurrenceLabel(rule) ?: ""}") {
                    Icon(AppIcons.Repeat, null, Modifier.size(15.dp), tint = c.ink)
                }
            }
        }

        if (draft.recurrence != null) {
            Text(
                "Starts ${selected?.let { friendlyDay(it, withDayNumber = true) } ?: "today"}, then repeats in Routines.",
                style = Type.meta,
                color = c.muted,
            )
            if (draft.availableFrom != null || draft.waitingOn.isNotEmpty()) {
                Text(
                    "Not before and Waiting on belong to one task, so they're left out of a repeat.",
                    style = Type.meta,
                    color = c.muted,
                )
            }
        }
        if (draft.approx) {
            Text("Guessed from a vague phrase — tap any day or time to adjust.", style = Type.meta, color = c.muted)
        }
    }

    if (datePicker) {
        val state = rememberDatePickerState(
            initialSelectedDateMillis = (selected ?: today).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
        )
        DatePickerDialog(
            onDismissRequest = { datePicker = false },
            confirmButton = {
                TextButton(
                    onClick = {
                        state.selectedDateMillis?.let { ms ->
                            onChange(draft.withDate(Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate()))
                        }
                        datePicker = false
                    },
                ) { Text("Set day") }
            },
            dismissButton = { TextButton(onClick = { datePicker = false }) { Text("Cancel") } },
        ) { DatePicker(state) }
    }
    if (timePicker) {
        val start = draft.time ?: LocalTime.of(9, 0)
        val state = rememberTimePickerState(start.hour, start.minute, DateFormat.is24HourFormat(LocalContext.current))
        AlertDialog(
            onDismissRequest = { timePicker = false },
            text = { TimePicker(state) },
            confirmButton = {
                TextButton(onClick = { onChange(draft.withTime(LocalTime.of(state.hour, state.minute))); timePicker = false }) {
                    Text("Set time")
                }
            },
            dismissButton = {
                Row {
                    if (draft.time != null) {
                        TextButton(onClick = { onChange(draft.withTime(null)); timePicker = false }) { Text("No time") }
                    }
                    TextButton(onClick = { timePicker = false }) { Text("Cancel") }
                }
            },
        )
    }
}

@Composable
private fun NotesCardContent(draft: TapeDraft, onChange: (TapeDraft) -> Unit) {
    val c = LocalColors.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        InlinePlainField(
            value = draft.notes,
            onValueChange = { onChange(draft.copy(notes = it)) },
            placeholder = "Notes for later…",
            style = Type.body,
            color = c.ink,
        )
        if (draft.notesTooLong) {
            LimitNote("Notes can be up to ${TaskLimits.NOTES_MAX} characters (these are ${draft.notes.trim().length}).")
        }
    }
}

@Composable
private fun ProjectCardContent(draft: TapeDraft, board: Board, onChange: (TapeDraft) -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(
            "Inbox",
            selected = draft.projectId == null,
            height = 36.dp,
            sheetStyle = true,
            onClick = { onChange(draft.printProject(null)) },
        )
        board.ws.projects.filter { it.isActive }.forEach { p ->
            FilterChip(
                p.title,
                selected = draft.projectId == p.id,
                height = 36.dp,
                sheetStyle = true,
                leading = { ProjectDot(p.id, 9.dp) },
                onClick = { onChange(draft.printProject(p.id)) },
            )
        }
    }
}

@Composable
private fun KickoffCardContent(draft: TapeDraft, onChange: (TapeDraft) -> Unit) {
    val c = LocalColors.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        InlinePlainField(
            value = draft.kickoff,
            onValueChange = { onChange(draft.copy(kickoff = it)) },
            placeholder = "What future-you needs first…",
            style = Type.note,
            color = c.noteFg,
            placeholderColor = c.noteMuted,
        )
        if (draft.kickoffTooLong) {
            LimitNote("Kickoff notes can be up to ${TaskLimits.KICKOFF_MAX} characters (this one is ${draft.kickoff.trim().length}).")
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NotBeforeCardContent(draft: TapeDraft, onChange: (TapeDraft) -> Unit) {
    var picker by remember { mutableStateOf(false) }
    val day = draft.availableFrom
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(
            day?.let { friendlyDay(it, withDayNumber = true) } ?: "Pick a day",
            selected = day != null,
            height = 34.dp,
            sheetStyle = true,
            onClick = { picker = true },
        )
        quickDays().forEach { (label, date) ->
            FilterChip(
                label,
                selected = day == date,
                height = 32.dp,
                onClick = { onChange(draft.withAvailableFrom(date)) },
            )
        }
    }
    if (picker) {
        val state = rememberDatePickerState(
            initialSelectedDateMillis = (day ?: Clock.today()).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
        )
        DatePickerDialog(
            onDismissRequest = { picker = false },
            confirmButton = {
                TextButton(
                    onClick = {
                        state.selectedDateMillis?.let { ms ->
                            onChange(draft.withAvailableFrom(Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate()))
                        }
                        picker = false
                    },
                ) { Text("Set day") }
            },
            dismissButton = { TextButton(onClick = { picker = false }) { Text("Cancel") } },
        ) { DatePicker(state) }
    }
}

@Composable
private fun WaitingCardContent(
    draft: TapeDraft,
    board: Board,
    onChange: (TapeDraft) -> Unit,
    onAddAnother: () -> Unit,
) {
    val c = LocalColors.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        draft.waitingOn.forEach { id ->
            val task = board.ws.task(id)
            val title = task?.title ?: "A task that is no longer here"
            val project = task?.project_id?.let { board.ws.project(it)?.title }
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    Modifier.size(20.dp).clip(RoundedCornerShape(6.dp)).background(c.ink),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(AppIcons.Check, null, Modifier.size(13.dp), tint = c.surface)
                }
                Column(Modifier.weight(1f)) {
                    Text(title, style = Type.rowTitle, color = c.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (project != null) {
                        Text(project, style = Type.meta, color = c.muted)
                    }
                }
                IconBtn(AppIcons.Close, "Stop waiting on $title", { onChange(draft.stopWaitingOn(id)) }, size = 15.dp, tint = c.muted)
            }
        }
        FilterChip("+ Another task", selected = false, height = 34.dp, onClick = onAddAnother)
    }
}

@Composable
private fun DebugConnectedCard(run: QuickAddRun, shape: RoundedCornerShape) {
    val c = LocalColors.current
    Surface(shape = shape, color = c.card, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("UNDER THE HOOD", style = Type.section, color = c.muted)
            Text(
                buildString {
                    append("parser ${"%.1f".format(run.parserMillis)} ms")
                    run.modelMillis?.let { append(" · model $it ms · ${run.attempts} ${if (run.attempts == 1) "try" else "tries"}") }
                    if (run.spans.isNotEmpty()) append("\ncut: ${run.spans.joinToString("; ")}")
                    run.note?.let { append("\n$it") }
                    if (run.raw.isNotBlank()) append("\nraw: ${run.raw.trim().replace(Regex("\\s+"), " ")}")
                },
                style = Type.meta,
                color = c.muted,
            )
        }
    }
}

/**
 * Connected bottom footer of the card stack: pull down anywhere here (or anywhere on the stack)
 * to add the task with rubber-band spring feedback, OR simply tap the Add pill button.
 * Because the capture canvas has no swipe-to-dismiss, missing or releasing early can never lose the task.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun PullOrTapAddBar(
    pullFraction: Float,
    armed: Boolean,
    shape: RoundedCornerShape,
    onPullDelta: (Float) -> Unit,
    onRelease: () -> Unit,
    onCancel: () -> Unit,
    onTapAdd: () -> Unit,
) {
    val c = LocalColors.current
    val haptic = LocalHapticFeedback.current
    var wasArmed by remember { mutableStateOf(false) }

    LaunchedEffect(armed) {
        if (armed && !wasArmed) haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        wasArmed = armed
    }

    val barBg = when {
        armed -> c.lime
        pullFraction > 0.02f -> lerp(c.surface, c.peachContainer, pullFraction)
        else -> c.surface
    }
    val barFg = if (armed) c.onLimeContainer else c.ink
    val pillBg by animateColorAsState(
        targetValue = if (armed) c.ink else c.peach,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "addPillBg",
    )
    val pillFg by animateColorAsState(
        targetValue = if (armed) c.lime else c.onPeach,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "addPillFg",
    )

    Row(
        Modifier
            .fillMaxWidth()
            .height(56.dp)
            .clip(shape)
            .background(barBg)
            .pointerInput(Unit) {
                detectVerticalDragGestures(
                    onVerticalDrag = { change, dy ->
                        change.consume()
                        onPullDelta(dy)
                    },
                    onDragEnd = onRelease,
                    onDragCancel = onCancel,
                )
            }
            .padding(start = 16.dp, end = 10.dp)
            .semantics(mergeDescendants = true) {
                contentDescription = "Pull down or tap to add task"
                onClick("Add task") { onTapAdd(); true }
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(
            if (armed) AppIcons.Check else AppIcons.ArrowDown,
            contentDescription = null,
            modifier = Modifier
                .size(18.dp)
                .graphicsLayer { translationY = if (armed) 0f else pullFraction * 4.dp.toPx() },
            tint = if (armed) c.onLimeContainer else c.muted,
        )
        Text(
            if (armed) "Release to add" else "Pull down to add",
            style = Type.label,
            color = if (armed) barFg else c.muted,
            modifier = Modifier.weight(1f),
        )
        Surface(
            onClick = onTapAdd,
            shape = CircleShape,
            color = pillBg,
            contentColor = pillFg,
        ) {
            Row(
                Modifier.padding(horizontal = 14.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Icon(if (armed) AppIcons.Check else AppIcons.ArrowDown, null, Modifier.size(15.dp), tint = pillFg)
                Text(if (armed) "Ready" else "Add", style = Type.label.copy(fontWeight = FontWeight.Bold), color = pillFg)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ComposerDock(
    active: TapeLine?,
    draft: TapeDraft,
    filedCount: Int,
    input: String,
    onInput: (String) -> Unit,
    onSubmit: () -> Unit,
    onSkip: () -> Unit,
    onQuickDate: (LocalDate) -> Unit,
    projects: List<Project>,
    onProject: (String?) -> Unit,
    candidates: List<Task>,
    onWaiting: (String) -> Unit,
    onAsk: (TapeLine) -> Unit,
    offered: List<TapeLine>,
    missed: Boolean,
    busy: Boolean,
    availability: Pair<ModelAvailability, String?>?,
    downloadLine: String?,
    onDownload: () -> Unit,
    autoFocus: Boolean,
) {
    val c = LocalColors.current
    Surface(
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        color = c.surface,
        border = BorderStroke(1.dp, c.divider),
        shadowElevation = 8.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                .padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (busy) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LoadingIndicator(modifier = Modifier.size(22.dp), color = c.focusAccent)
                    Text("Reading what you said…", style = Type.body, color = c.muted)
                }
                return@Column
            }

            // Status eyebrow + Skip action.
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                val eyebrow = when {
                    active == null && draft.canTear -> "ALL SET · PULL OR TAP ADD ABOVE"
                    active == null -> "GIVE IT A TITLE TO ADD"
                    active == TapeLine.What && filedCount > 0 -> "READY FOR THE NEXT ONE · WHAT"
                    else -> "ADDING · ${sectionBadge(active)}"
                }
                Box(
                    Modifier
                        .size(7.dp)
                        .clip(CircleShape)
                        .background(if (active == null && draft.canTear) c.lime else c.peach),
                )
                Spacer(Modifier.width(8.dp))
                Text(eyebrow, style = Type.section, color = c.muted, modifier = Modifier.weight(1f))
                if (active != null && active != TapeLine.What) {
                    Text(
                        "Skip",
                        style = Type.label,
                        color = c.muted,
                        modifier = Modifier
                            .clip(CircleShape)
                            .clickable(role = Role.Button, onClick = onSkip)
                            .padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }

            // Contextual quick-pick chips (projects, quick dates, task candidates, or + optional sections).
            when (active) {
                TapeLine.Project -> {
                    FlowRow(
                        Modifier.heightIn(max = 108.dp).verticalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        FilterChip("Inbox", selected = false, height = 38.dp, sheetStyle = true, onClick = { onProject(null) })
                        projects.forEach { p ->
                            FilterChip(
                                p.title,
                                selected = false,
                                height = 38.dp,
                                sheetStyle = true,
                                leading = { ProjectDot(p.id, 9.dp) },
                                onClick = { onProject(p.id) },
                            )
                        }
                    }
                }
                TapeLine.When -> {
                    Row(
                        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        quickDays().forEach { (label, date) ->
                            SuggestionPill(label) { onQuickDate(date) }
                        }
                        if (input.isBlank()) {
                            offered.forEach { line ->
                                SuggestionPill("+ ${sectionTitle(line)}") { onAsk(line) }
                            }
                        }
                    }
                }
                TapeLine.Waiting -> {
                    if (candidates.isEmpty()) {
                        Text("No open tasks match.", style = Type.meta, color = c.muted)
                    } else {
                        FlowRow(
                            Modifier.heightIn(max = 108.dp).verticalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            candidates.forEach { t ->
                                FilterChip(t.title, selected = false, height = 36.dp, sheetStyle = true, onClick = { onWaiting(t.id) })
                            }
                        }
                    }
                }
                else -> {
                    if (offered.isNotEmpty() && input.isBlank()) {
                        Row(
                            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            offered.forEach { line ->
                                SuggestionPill("+ ${sectionTitle(line)}") { onAsk(line) }
                            }
                        }
                    }
                }
            }

            // Input pill + morphing peach ↑ submit button.
            if (active != null && active != TapeLine.Project) {
                val focus = remember { FocusRequester() }
                val focusManager = LocalFocusManager.current
                if (autoFocus) {
                    LaunchedEffect(active) { focus.requestFocus() }
                }
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    ComposerTextField(
                        value = input,
                        onValueChange = onInput,
                        placeholder = example(active),
                        modifier = Modifier.weight(1f).focusRequester(focus),
                        imeAction = if (active == TapeLine.Waiting) ImeAction.Done else ImeAction.Send,
                        onImeAction = if (active == TapeLine.Waiting) ({ focusManager.clearFocus() }) else onSubmit,
                    )
                    if (active != TapeLine.Waiting) {
                        ExpressiveSubmitButton(enabled = input.isNotBlank(), onClick = onSubmit)
                    }
                }
            }

            if (missed) {
                Text("Couldn't find a day in that — try \"friday\" or \"in 3 days\".", style = Type.meta, color = c.urgentFg)
            }

            // Subtle on-device model status when starting a task.
            if (active == TapeLine.What && draft.printed.isEmpty()) {
                when (availability?.first) {
                    ModelAvailability.Downloadable -> Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        SuggestionPill("Download Gemini Nano", onDownload)
                        downloadLine?.let { Text(it, style = Type.meta, color = c.muted) }
                    }
                    ModelAvailability.Downloading -> Text("Downloading Gemini Nano…", style = Type.meta, color = c.muted)
                    else -> Unit
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ExpressiveSubmitButton(enabled: Boolean, onClick: () -> Unit) {
    val c = LocalColors.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val corner by animateDpAsState(
        targetValue = when {
            pressed -> 14.dp
            enabled -> 18.dp
            else -> 25.dp
        },
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "submitCorner",
    )
    val bg by animateColorAsState(
        targetValue = if (enabled) c.peach else c.soft,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "submitBg",
    )
    val fg by animateColorAsState(
        targetValue = if (enabled) c.onPeach else c.muted,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "submitFg",
    )
    Surface(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.size(50.dp).semantics { contentDescription = "Add detail" },
        shape = RoundedCornerShape(corner),
        color = bg,
        contentColor = fg,
        interactionSource = interaction,
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(AppIcons.ArrowUp, null, Modifier.size(22.dp), tint = fg)
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ComposerTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    imeAction: ImeAction = ImeAction.Send,
    onImeAction: () -> Unit = {},
) {
    val c = LocalColors.current
    var focused by remember { mutableStateOf(false) }
    val borderColor by animateColorAsState(
        targetValue = if (focused) c.focusAccent else c.line,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "composerFieldBorder",
    )
    Box(
        modifier
            .heightIn(min = 50.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(c.ground)
            .border(if (focused) 1.5.dp else 1.dp, borderColor, RoundedCornerShape(22.dp))
            .padding(horizontal = 16.dp, vertical = 13.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (value.isEmpty()) {
            Text(placeholder, style = Type.body, color = c.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        BasicTextField(
            value = value,
            // A pasted line break would otherwise land in the title.
            onValueChange = { onValueChange(it.replace(Regex("\\s*[\\r\\n]+\\s*"), " ")) },
            textStyle = Type.body.copy(color = c.ink),
            // Single-line, like the composer before it: Enter sends instead of putting a line break in a title.
            singleLine = true,
            cursorBrush = SolidColor(c.peach),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = imeAction),
            keyboardActions = KeyboardActions(onAny = { onImeAction() }),
            modifier = Modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused },
        )
    }
}

@Composable
private fun InlinePlainField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    style: androidx.compose.ui.text.TextStyle,
    color: Color,
    placeholderColor: Color = LocalColors.current.muted,
) {
    Box(Modifier.fillMaxWidth()) {
        if (value.isEmpty()) {
            Text(placeholder, style = style, color = placeholderColor)
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            textStyle = style.copy(color = color),
            cursorBrush = SolidColor(LocalColors.current.peach),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun SuggestionPill(text: String, onClick: () -> Unit) {
    val c = LocalColors.current
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = c.card,
        contentColor = c.ink,
        border = BorderStroke(1.dp, c.line),
    ) {
        Text(
            text,
            style = Type.label.copy(fontSize = 13.sp),
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 13.dp, vertical = 8.dp),
        )
    }
}

@Composable
private fun ReadOnlyChip(text: String, description: String, leading: @Composable () -> Unit) {
    val c = LocalColors.current
    Row(
        Modifier
            .height(34.dp)
            .clip(CircleShape)
            .border(1.2.dp, c.line, CircleShape)
            .padding(horizontal = 12.dp)
            .semantics(mergeDescendants = true) { contentDescription = description },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        leading()
        Text(text, style = Type.label, color = c.ink, maxLines = 1)
    }
}
