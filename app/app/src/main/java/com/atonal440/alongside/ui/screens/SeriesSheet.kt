package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStatus
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.NEXT_UNKNOWN
import com.atonal440.alongside.domain.STOPPED_LABEL
import com.atonal440.alongside.domain.SeriesDraft
import com.atonal440.alongside.domain.hasDone
import com.atonal440.alongside.domain.justAfterNext
import com.atonal440.alongside.domain.nextOccurrenceLabel
import com.atonal440.alongside.domain.occurrenceLabel
import com.atonal440.alongside.domain.parseInstant
import com.atonal440.alongside.domain.recurrenceLabel
import com.atonal440.alongside.domain.setDueLabel
import com.atonal440.alongside.domain.skipUntil
import com.atonal440.alongside.domain.stepsProblem
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.DatePickerModal
import com.atonal440.alongside.ui.components.OutlineButton
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.Tag
import com.atonal440.alongside.ui.components.TonalButton
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

/**
 * A repeating series: the template every new occurrence copies, and whether it is running. The schedule itself cannot change
 * once a series exists (the worker keeps it fixed), so a different rhythm means ending this one and starting another.
 * Edits reach occurrences that have not been made yet; tasks already on the list are not touched.
 */
@Composable
fun SeriesSheet(
    duty: Duty,
    ws: Workspace,
    stopped: Boolean,
    onSave: (initial: SeriesDraft, draft: SeriesDraft) -> Unit,
    onStatus: (DutyStatus) -> Unit,
    /** Moves the series on from its next occurrence (`from`) so nothing before `notBefore` is made; `next` names the occurrence when it is known. */
    onNext: (from: String?, notBefore: String, next: String?) -> Unit,
    onStartEarly: (occurrenceAt: String) -> Unit,
    onDismiss: () -> Unit,
) {
    val c = LocalColors.current
    val initial = remember(duty.id) { SeriesDraft.from(duty, ws) }
    var title by remember(duty.id) { mutableStateOf(initial.title) }
    var notes by remember(duty.id) { mutableStateOf(initial.notes) }
    var plan by remember(duty.id) { mutableStateOf(initial.plan) }
    var catchUpAll by remember(duty.id) { mutableStateOf(initial.catchUpAll) }
    var planning by remember(duty.id) { mutableStateOf(initial.planning) }
    var steps by remember(duty.id) { mutableStateOf(initial.steps) }
    var leadDays by remember(duty.id) { mutableStateOf(initial.leadDays) }
    val stepsProblem = stepsProblem(steps, leadDays, duty.rrule)
    var confirmEnd by remember(duty.id) { mutableStateOf(false) }
    val titleTooLong = title.trim().length > TaskLimits.TITLE_MAX
    val notesTooLong = notes.trim().length > TaskLimits.NOTES_MAX
    val changed = title.trim() != initial.title.trim() || notes.trim() != initial.notes.trim() || plan != initial.plan || catchUpAll != initial.catchUpAll ||
        !planning.isSameAs(initial.planning) || steps != initial.steps || leadDays != initial.leadDays
    val canSave = title.isNotBlank() && !titleTooLong && !notesTooLong && planning.isValid && stepsProblem == null && changed

    AlongsideSheet(onDismiss) {
        Column(
            Modifier
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
        ) {
            Text("Repeating task", style = Type.sheetTitle, color = c.ink, modifier = Modifier.padding(top = 8.dp, bottom = 8.dp))
            Row(
                Modifier.padding(bottom = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Tag(recurrenceLabel(duty.rrule) ?: "Repeats", c.lavender, c.ink)
                when {
                    duty.isEnded -> Tag("Ended", c.soft, c.muted)
                    duty.isPaused -> Tag("Paused", c.urgentBg, c.urgentFg)
                    stopped -> Tag(STOPPED_LABEL, c.soft, c.muted)
                    else -> nextOccurrenceLabel(duty)?.let { Text("Next $it", style = Type.meta, color = c.muted) }
                }
            }
            if (!duty.isEnded && !stopped && !duty.firstUnknown) NextOccurrence(duty, onNext, onStartEarly)
            Field(title, { title = it }, "What repeats", Type.body)
            if (titleTooLong) LimitNote("Titles can be up to ${TaskLimits.TITLE_MAX} characters (this is ${title.trim().length}).")
            Spacer(Modifier.height(10.dp))
            Field(notes, { notes = it }, "Notes (optional)", Type.body, singleLine = false)
            if (notesTooLong) LimitNote("Notes can be up to ${TaskLimits.NOTES_MAX} characters (these are ${notes.trim().length}).")
            Column(Modifier.padding(top = 20.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                StepsEditor(steps, leadDays, stepsProblem, { steps = it }, { leadDays = it })
                Column {
                    SheetLabel("Kind")
                    Segmented(listOf("Action", "Plan"), if (plan) 1 else 0) { plan = it == 1 }
                }
                Column {
                    SheetLabel("If some get missed")
                    Segmented(listOf("Only the latest", "Every one"), if (catchUpAll) 1 else 0) { catchUpAll = it == 1 }
                }
                PlanningFields(planning, ws) { planning = it }
            }
            Text("Changes apply to the ones still to come.", style = Type.meta, color = c.muted, modifier = Modifier.padding(top = 10.dp))
            PrimaryButton(
                text = "Save changes",
                icon = AppIcons.Check,
                onClick = { onSave(initial, SeriesDraft(title, notes, plan, catchUpAll, planning, steps, leadDays)); onDismiss() },
                enabled = canSave,
                modifier = Modifier.fillMaxWidth().padding(top = 18.dp),
            )
            if (!duty.isEnded) {
                TonalButton(
                    text = if (duty.isPaused) "Resume repeat" else "Pause repeat",
                    onClick = { onStatus(if (duty.isPaused) DutyStatus.ACTIVE else DutyStatus.PAUSED); onDismiss() },
                    modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                )
            }
            if (duty.isEnded) {
                Spacer(Modifier.height(24.dp))
            } else if (!confirmEnd) {
                OutlineButton(
                    text = "End this repeat",
                    onClick = { confirmEnd = true },
                    destructive = true,
                    modifier = Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 24.dp),
                )
            } else {
                Text(
                    "Ending can't be undone, and no more will be made. Tasks already made stay.",
                    style = Type.meta,
                    color = c.urgentFg,
                    modifier = Modifier.padding(top = 12.dp),
                )
                OutlineButton(
                    text = "Yes, end it",
                    onClick = { onStatus(DutyStatus.ENDED); onDismiss() },
                    destructive = true,
                    modifier = Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 24.dp),
                )
            }
        }
    }
}

/** What can be done about the next occurrence before it has a task: skip it, skip further, or make its task now. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NextOccurrence(duty: Duty, onNext: (from: String?, notBefore: String, next: String?) -> Unit, onStartEarly: (occurrenceAt: String) -> Unit) {
    val c = LocalColors.current
    val next = duty.next_occurrence_at
    var picking by remember(duty.id) { mutableStateOf(false) }
    /** The one that was next before the last skip made here, for taking it back. */
    var skipped by remember(duty.id) { mutableStateOf<String?>(null) }
    var note by remember(duty.id) { mutableStateOf<String?>(null) }
    fun skipTo(notBefore: String) { skipped = next; note = null; onNext(next, notBefore, null) }

    Column(Modifier.padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (next == null) {
            Text(NEXT_UNKNOWN, style = Type.meta, color = c.muted)
        } else {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                TonalButton("Skip this one", onClick = { justAfterNext(duty)?.let(::skipTo) })
                TonalButton("Skip until…", onClick = { picking = true })
                if (!duty.isPaused) {
                    TonalButton("Do it early", onClick = { skipped = null; note = "Added to your tasks, due ${setDueLabel(duty, next)}."; onStartEarly(next) })
                }
            }
        }
        note?.let { Text(it, style = Type.meta, color = c.muted) }
        // The worker refuses one that has passed.
        skipped?.takeIf { it != next && parseInstant(it)?.isAfter(Clock.now()) == true }?.let { back ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Skipped ${occurrenceLabel(back, duty)}.", style = Type.meta, color = c.muted)
                TonalButton("Undo", onClick = { skipped = null; onNext(next, back, back) })
            }
        }
    }
    if (picking) {
        DatePickerModal(
            initialDate = null,
            onConfirm = { day -> skipUntil(duty, day)?.let(::skipTo) ?: run { note = "The next one is already on or after that day." } },
            onDismiss = { picking = false },
            confirmLabel = "Skip until then",
        )
    }
}

/** Asks before a task a series made is let go. */
@Composable
internal fun SkipDialog(task: Task, tasks: List<Task>, onSkip: (finish: Boolean) -> Unit, onDismiss: () -> Unit) {
    val c = LocalColors.current
    val started = hasDone(task, tasks)
    val steps = tasks.any { it.parent_id == task.id }
    if (!started) {
        ConfirmDialog(
            "Skip this one?", "This deletes the task${if (steps) " and its steps" else ""}. The repeat carries on.", "Delete and skip", danger = true,
            onConfirm = { onSkip(false) }, onDismiss = onDismiss,
        )
        return
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.surface,
        titleContentColor = c.ink,
        textContentColor = c.muted,
        shape = RoundedCornerShape(28.dp),
        title = { Text("Skip this one?", style = Type.sheetTitle) },
        text = { Text("Some steps are done. You can finish it and drop the steps left, or delete all of it.", style = Type.body) },
        confirmButton = {
            Column(horizontalAlignment = Alignment.End) {
                TextButton(onClick = { onDismiss(); onSkip(true) }) { Text("Finish as it is", color = c.focusAccent) }
                TextButton(onClick = { onDismiss(); onSkip(false) }) { Text("Delete it all", color = c.urgentFg) }
                TextButton(onClick = onDismiss) { Text("Keep", color = c.ink) }
            }
        },
    )
}
