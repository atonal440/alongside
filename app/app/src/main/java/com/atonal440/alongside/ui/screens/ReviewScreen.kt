package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.EditPart
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.domain.Refusal
import com.atonal440.alongside.domain.RefusedField
import com.atonal440.alongside.domain.refusals
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.OutlineButton
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import kotlinx.coroutines.delay

/** How long the buttons ignore taps once the list has changed: the next change moves up under the finger, and it could be a delete. */
private const val SETTLE_MS = 600L

private const val LONG_VALUE_LINES = 5

@Immutable
class ReviewActions(
    /** Sends a change again: all of it, or only the given parts. */
    val onRetry: (id: Long, parts: Set<EditPart>?) -> Unit,
    val onDiscard: (id: Long) -> Unit,
    /** Gets the changes on show whose subject still exists, so one refused since then stays. The parts are those of the edits not to be sent whole. */
    val onRetryAll: (List<RetainedOp>, parts: Map<Long, Set<EditPart>>) -> Unit,
    /** Gets the changes that were on show. */
    val onDiscardAll: (List<RetainedOp>) -> Unit,
    val onClose: () -> Unit,
)

/** As "id PART", one for each part left out. */
private val leftOutSaver = listSaver<Map<Long, Set<EditPart>>, String>(
    save = { left -> left.flatMap { (id, parts) -> parts.map { "$id ${it.name}" } } },
    restore = { saved -> saved.map { it.split(' ') }.groupBy({ it[0].toLong() }, { EditPart.valueOf(it[1]) }).mapValues { it.value.toSet() } },
)

/** Changes the server refused, each against what is there now: keep the person's version, or parts of it, or let it go. */
@Composable
fun ReviewScreen(ops: List<RetainedOp>, ws: Workspace, actions: ReviewActions) {
    val c = LocalColors.current
    val refused = remember(ops, ws) { refusals(ops, ws) }
    var settledOn by remember { mutableStateOf(refused) }
    LaunchedEffect(refused) {
        if (settledOn != refused) { delay(SETTLE_MS); settledOn = refused }
    }
    val settled = settledOn == refused
    // Kept here, not in the cards: a card that scrolls away would forget it.
    var leftOut by rememberSaveable(stateSaver = leftOutSaver) { mutableStateOf(emptyMap<Long, Set<EditPart>>()) }
    fun Refusal.chosen() = choices - leftOut[id].orEmpty()
    // All but what was left out, not just what differs now: when all are sent, an earlier one can change the rest first.
    // One that waits shows nothing to choose, so it is sent whole.
    fun Refusal.partsToSend() = if (!canRetry) null else leftOut[id].orEmpty().intersect(choices).takeIf { it.isNotEmpty() }?.let { EditPart.entries.toSet() - it }
    var discarding by remember { mutableStateOf<Refusal?>(null) }
    var discardingAll by remember { mutableStateOf<List<RetainedOp>?>(null) }

    LazyColumn(
        Modifier.fillMaxSize().background(c.ground).statusBarsPadding().navigationBarsPadding(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "title") {
            Column {
                IconBtn(AppIcons.Back, "Back", actions.onClose, tonal = true)
                Text("Needs attention", style = Type.display, color = c.ink, modifier = Modifier.padding(start = 4.dp, top = 10.dp))
                Text(
                    if (refused.isEmpty()) "Nothing left to decide." else "The server didn't take these changes. Send yours again, or keep what's there.",
                    style = Type.body, color = c.muted, modifier = Modifier.padding(start = 4.dp, top = 6.dp, bottom = 4.dp),
                )
            }
        }
        items(refused, key = { it.id }) { refusal ->
            RefusalCard(
                refusal, refusal.chosen(), settled,
                onChoose = { part, on -> leftOut = leftOut + (refusal.id to leftOut[refusal.id].orEmpty().let { if (on) it - part else it + part }) },
                onRetry = { actions.onRetry(refusal.id, refusal.partsToSend()) },
                onDiscard = { if (refusal.discardedAlong > 0 || refusal.creates) discarding = refusal else actions.onDiscard(refusal.id) },
            )
        }
        if (refused.size > 1) item(key = "all") {
            val sent = refused.filterNot { it.gone }
            val undecided = sent.any { it.canRetry && it.choices.isNotEmpty() && it.chosen().isEmpty() }
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlineButton("Try all again", onClick = {
                    val ids = sent.mapTo(HashSet()) { it.id }
                    actions.onRetryAll(ops.filter { it.id in ids }, sent.mapNotNull { r -> r.partsToSend()?.let { r.id to it } }.toMap())
                }, modifier = Modifier.weight(1f), enabled = settled && sent.any { !it.alreadyDone } && !undecided)
                OutlineButton("Discard all", onClick = { discardingAll = ops }, modifier = Modifier.weight(1f), enabled = settled, destructive = true)
            }
        }
    }

    discarding?.let { refusal ->
        val along = when (refusal.discardedAlong) {
            0 -> ""
            1 -> " Another change that only makes sense with it goes too."
            else -> " ${refusal.discardedAlong} other changes that only make sense with it go too."
        }
        ConfirmDialog(
            "Discard this change?", "“${refusal.change}” was never saved on the server.$along", "Discard", danger = true,
            onConfirm = { actions.onDiscard(refusal.id) }, onDismiss = { discarding = null },
        )
    }
    discardingAll?.let { seen ->
        ConfirmDialog(
            "Discard all ${seen.size} changes?", "None of them were saved on the server, so this can't be undone.", "Discard all", danger = true,
            onConfirm = { actions.onDiscardAll(seen) }, onDismiss = { discardingAll = null },
        )
    }
}

@Composable
private fun RefusalCard(
    refusal: Refusal, chosen: Set<EditPart>, enabled: Boolean,
    onChoose: (EditPart, Boolean) -> Unit, onRetry: () -> Unit, onDiscard: () -> Unit,
) {
    val c = LocalColors.current
    val choices = refusal.choices

    Surface(shape = RoundedCornerShape(24.dp), color = c.card, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(refusal.subject ?: refusal.change, style = Type.rowTitle, color = c.ink)
                if (refusal.subject != null) Text(refusal.change, style = Type.label, color = c.muted)
                Text(
                    when {
                        refusal.gone -> "It no longer exists, so there is nothing left to change."
                        refusal.alreadyDone -> "It is already the way you wanted it."
                        refusal.conflict -> "It was changed somewhere else first."
                        refusal.waiting -> "${refusal.reason} Decide that one first."
                        else -> refusal.reason
                    },
                    style = Type.body, color = if (refusal.gone || refusal.alreadyDone) c.muted else c.urgentFg, modifier = Modifier.padding(top = 2.dp),
                )
            }
            if (!refusal.gone) refusal.fields.forEach { field ->
                val part = field.part.takeIf { it in choices && refusal.canRetry }
                FieldRow(field, chosen = part?.let { it in chosen }, onChoose = { on -> if (part != null) onChoose(part, on) })
            }
            if (refusal.sendsEverything && refusal.canRetry) {
                Text("Editing a routine sends all its details, so a difference may be a change made elsewhere.", style = Type.meta, color = c.muted)
            }
            if (refusal.canRetry && refusal.sentAlong > 0) {
                Text(
                    if (refusal.sentAlong == 1) "Another change that waited for this one is sent with it." else "${refusal.sentAlong} other changes that waited for this one are sent with it.",
                    style = Type.meta, color = c.muted,
                )
            }
            val compared = refusal.conflict && refusal.fields.any { it.now != null }
            if (refusal.canRetry) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    PrimaryButton(
                        if (compared) "Use mine" else "Try again",
                        onClick = onRetry,
                        modifier = Modifier.weight(1f), enabled = enabled && (choices.isEmpty() || chosen.isNotEmpty()),
                    )
                    OutlineButton(if (compared) "Keep current" else "Discard", onClick = onDiscard, modifier = Modifier.weight(1f), enabled = enabled, destructive = !compared)
                }
            } else {
                OutlineButton(if (refusal.waiting && !refusal.gone) "Discard" else "Dismiss", onClick = onDiscard, enabled = enabled, destructive = refusal.waiting && !refusal.gone)
            }
        }
    }
}

/** What is there now and the person's version. [chosen] is null when there is nothing to choose. */
@Composable
private fun FieldRow(field: RefusedField, chosen: Boolean?, onChoose: (Boolean) -> Unit) {
    val c = LocalColors.current
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(c.surfaceHigh)
            .then(if (chosen != null) Modifier.toggleable(chosen, role = Role.Checkbox, onValueChange = onChoose) else Modifier)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(field.label, style = Type.label, color = c.muted)
            when {
                field.now == null -> Value(null, field.yours, strong = false)
                !field.differs -> Value("Same", field.now, strong = false)
                else -> {
                    Value("Now", field.now, strong = chosen == false)
                    Value("Yours", field.yours, strong = chosen != false)
                }
            }
        }
        if (chosen != null) Checkbox(
            chosen, onCheckedChange = null,
            colors = CheckboxDefaults.colors(checkedColor = c.focusAccent, uncheckedColor = c.muted, checkmarkColor = c.card),
        )
    }
}

@Composable
private fun Value(label: String?, text: String, strong: Boolean) {
    val c = LocalColors.current
    var open by rememberSaveable { mutableStateOf(false) }
    var cut by remember(text) { mutableStateOf(false) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (label != null) Text(label, style = Type.meta, color = c.muted, modifier = Modifier.width(38.dp).padding(top = 3.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text,
                style = if (strong) Type.body.copy(fontWeight = FontWeight.Bold) else Type.body,
                color = if (strong) c.ink else c.muted,
                maxLines = if (open) Int.MAX_VALUE else LONG_VALUE_LINES,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = { if (!open) cut = it.hasVisualOverflow },
            )
            // Long notes can differ far down, so all of them can be read.
            if (cut) Text(if (open) "Show less" else "Show all", style = Type.label, color = c.focusAccent, modifier = Modifier.clickable { open = !open }.padding(vertical = 6.dp))
        }
    }
}
