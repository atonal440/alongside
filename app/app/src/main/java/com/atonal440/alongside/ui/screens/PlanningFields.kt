package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.PlanningDraft
import com.atonal440.alongside.domain.QuickAddMarks
import com.atonal440.alongside.domain.formatEstimate
import com.atonal440.alongside.domain.label
import com.atonal440.alongside.domain.parseEstimate
import com.atonal440.alongside.domain.tagOrder
import com.atonal440.alongside.domain.tagTitleKey
import com.atonal440.alongside.domain.typedTagTitle
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.theme.Type

/** Offered as chips, for filling in an estimate and for filtering by one. */
internal val COMMON_ESTIMATES = listOf(15, 30, 60, 120)
private const val TAG_SUGGESTIONS = 12

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChipFlow(content: @Composable () -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

/** Priority, estimate and tags, for the task, routine and new-task forms. */
@Composable
internal fun PlanningFields(held: PlanningDraft, ws: Workspace, onChange: (PlanningDraft) -> Unit) {
    val draft = held.matchedTo(ws.tags)
    Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
        Column {
            SheetLabel("Priority")
            ChipFlow {
                Priority.entries.forEach { p ->
                    FilterChip(p.label, selected = draft.priority == p, height = 38.dp, sheetStyle = true, onClick = { onChange(draft.copy(priority = p)) })
                }
            }
        }
        Column {
            SheetLabel("Takes about")
            ChipFlow {
                COMMON_ESTIMATES.forEach { minutes ->
                    val on = parseEstimate(draft.estimate) == minutes
                    FilterChip(
                        formatEstimate(minutes), selected = on, height = 38.dp, sheetStyle = true,
                        onClick = { onChange(draft.copy(estimate = if (on) "" else formatEstimate(minutes))) },
                    )
                }
            }
            Spacer(Modifier.height(10.dp))
            Field(draft.estimate, { onChange(draft.copy(estimate = it)) }, "Or type 45m, 2h, 1h 30m", Type.body, capitalization = KeyboardCapitalization.None)
            draft.estimateError?.let { LimitNote(it) }
        }
        TagPicker(draft, ws, onChange)
    }
}

/** Picked tags, then a box to find or make another. What is typed there counts when the form is saved. */
@Composable
private fun TagPicker(draft: PlanningDraft, ws: Workspace, onChange: (PlanningDraft) -> Unit) {
    val picked = ws.tagsOf(draft.tagIds)
    val name = typedTagTitle(draft.tagText)
    val matching = remember(ws.tags, draft.tagIds, name) {
        ws.tags.filter { it.id !in draft.tagIds && tagTitleKey(name) in tagTitleKey(it.title) }.sortedWith(tagOrder).take(TAG_SUGGESTIONS)
    }
    val added = draft.addTyped(ws.tags)
    val hasRoom = draft.tagIds.size + draft.newTags.size < QuickAddMarks.TASK_TAGS_MAX

    Column {
        SheetLabel("Tags")
        if (picked.isNotEmpty() || draft.newTags.isNotEmpty()) {
            ChipFlow {
                picked.forEach { tag ->
                    FilterChip(
                        "@${tag.title} ×", selected = true, height = 38.dp, sheetStyle = true, showCheck = false,
                        onClick = { onChange(draft.toggleTag(tag)) },
                        modifier = Modifier.semantics { contentDescription = "Remove tag ${tag.title}" },
                    )
                }
                draft.newTags.forEach { title ->
                    FilterChip(
                        "@$title (new) ×", selected = true, height = 38.dp, sheetStyle = true, showCheck = false,
                        onClick = { onChange(draft.copy(newTags = draft.newTags - title)) },
                        modifier = Modifier.semantics { contentDescription = "Remove new tag $title" },
                    )
                }
            }
            Spacer(Modifier.height(10.dp))
        }
        Field(
            draft.tagText, { onChange(draft.copy(tagText = it)) }, "Find or make a tag", Type.body,
            capitalization = KeyboardCapitalization.None, imeAction = ImeAction.Done, onImeAction = { onChange(added) },
        )
        draft.tagError?.let { LimitNote(it) }
        val makes = added.newTags.size > draft.newTags.size
        if (hasRoom && (matching.isNotEmpty() || makes)) {
            Spacer(Modifier.height(10.dp))
            ChipFlow {
                matching.forEach { tag ->
                    FilterChip(
                        "@${tag.title}", selected = false, height = 36.dp, sheetStyle = true,
                        onClick = { onChange(draft.toggleTag(tag).copy(tagText = "")) },
                        modifier = Modifier.semantics { contentDescription = "Add tag ${tag.title}" },
                    )
                }
                if (makes) FilterChip("+ Make @${added.newTags.last()}", selected = false, height = 36.dp, sheetStyle = true, onClick = { onChange(added) })
            }
        }
    }
}
