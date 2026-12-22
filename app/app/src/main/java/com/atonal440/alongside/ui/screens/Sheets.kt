package com.atonal440.alongside.ui.screens

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButton
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Filters
import com.atonal440.alongside.domain.INBOX
import com.atonal440.alongside.domain.Kind
import com.atonal440.alongside.domain.NapChoice
import com.atonal440.alongside.domain.Order
import com.atonal440.alongside.domain.Show
import com.atonal440.alongside.domain.When
import com.atonal440.alongside.domain.flatten
import com.atonal440.alongside.domain.formatEstimate
import com.atonal440.alongside.domain.label
import com.atonal440.alongside.domain.pathTitle
import com.atonal440.alongside.domain.projectTreeOf
import com.atonal440.alongside.domain.tagOrder
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.ExpressiveBadge
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.ProjectDot
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

private fun <T> Set<T>.toggle(item: T) = if (item in this) this - item else this + item

@OptIn(ExperimentalMaterial3Api::class)
@Composable
/** [sideMargin] leaves a gap each side of the phone, for a sheet that should read as a narrower strip. */
internal fun AlongsideSheet(onDismiss: () -> Unit, sideMargin: Dp = 0.dp, content: @Composable () -> Unit) {
    val c = LocalColors.current
    val screenWidth = LocalConfiguration.current.screenWidthDp.dp
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetMaxWidth = if (sideMargin > 0.dp) minOf(BottomSheetDefaults.SheetMaxWidth, screenWidth - sideMargin * 2) else BottomSheetDefaults.SheetMaxWidth,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = c.surface,
        scrimColor = c.scrim,
        shape = RoundedCornerShape(topStart = 32.dp, topEnd = 32.dp),
        dragHandle = {
            Box(
                Modifier
                    .padding(top = 12.dp, bottom = 4.dp)
                    .size(40.dp, 4.dp)
                    .clip(CircleShape)
                    .background(c.line),
            )
        },
    ) { content() }
}

@Composable
internal fun SheetLabel(text: String) {
    Text(text.uppercase(), style = Type.section, color = LocalColors.current.muted, modifier = Modifier.padding(bottom = 10.dp))
}

/** "Narrow it down": the full filter set, applied when the person taps "Show N tasks". */
@Composable
fun FiltersSheet(board: Board, current: Filters, onApply: (Filters) -> Unit, onDismiss: () -> Unit) {
    val c = LocalColors.current
    var draft by remember { mutableStateOf(current) }
    val matching = remember(draft, board) { board.filtered(draft).size }

    AlongsideSheet(onDismiss) {
        Column(Modifier.navigationBarsPadding()) {
            Row(
                Modifier.padding(start = 20.dp, end = 12.dp, top = 8.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Narrow it down", style = Type.sheetTitle, color = c.ink, modifier = Modifier.weight(1f))
                Surface(
                    onClick = { draft = draft.cleared().copy(query = draft.query) },
                    shape = CircleShape,
                    color = c.soft,
                ) {
                    Text(
                        "Clear all",
                        style = Type.label,
                        color = c.ink,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    )
                }
            }
            Column(
                Modifier
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState())
                    .padding(start = 20.dp, end = 20.dp, top = 8.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                Column {
                    SheetLabel("Show me")
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(
                            Show.Ready to "Ready now",
                            Show.Focus to "Focus",
                            Show.Waiting to "Waiting on something",
                            Show.Napping to "Napping",
                            Show.Someday to "Someday",
                            Show.Done to "Done",
                        ).forEach { (show, label) ->
                            FilterChip(
                                label,
                                selected = show in draft.show,
                                count = board.counts.of(show),
                                height = 40.dp,
                                sheetStyle = true,
                                onClick = { draft = draft.copy(show = draft.show.toggle(show).ifEmpty { setOf(Show.Ready) }) },
                            )
                        }
                    }
                }
                Column {
                    SheetLabel("When")
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        When.entries.forEach { w ->
                            FilterChip(
                                w.label,
                                selected = w in draft.whens,
                                height = 40.dp,
                                sheetStyle = true,
                                onClick = { draft = draft.copy(whens = draft.whens.toggle(w)) },
                            )
                        }
                    }
                }
                Column {
                    SheetLabel("Project")
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        // An archived project is only here while it is picked, so that it can be let go.
                        val archived = board.ws.projects.filter { it.id in current.projects && board.ws.isHidden(it.id) }
                        (projectTreeOf(board.ws.openProjects).flatten().map { it.project } + archived).forEach { p ->
                            FilterChip(
                                if (p in archived) "${board.ws.pathTitle(p.id)} (Archived)" else board.ws.pathTitle(p.id),
                                selected = p.id in draft.projects,
                                height = 40.dp,
                                sheetStyle = true,
                                leading = { ProjectDot(p.id, 10.dp) },
                                onClick = { draft = draft.copy(projects = draft.projects.toggle(p.id)) },
                            )
                        }
                        FilterChip(
                            "Inbox",
                            selected = INBOX in draft.projects,
                            height = 40.dp,
                            sheetStyle = true,
                            onClick = { draft = draft.copy(projects = draft.projects.toggle(INBOX)) },
                        )
                    }
                }
                Column {
                    SheetLabel("Kind")
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Kind.entries.forEach { k ->
                            FilterChip(
                                k.label,
                                selected = k in draft.kinds,
                                height = 40.dp,
                                sheetStyle = true,
                                leading = if (k == Kind.Repeating) ({ Icon(AppIcons.Repeat, null, Modifier.size(16.dp), tint = c.ink) }) else null,
                                onClick = { draft = draft.copy(kinds = draft.kinds.toggle(k)) },
                            )
                        }
                    }
                }
                Column {
                    SheetLabel("Priority")
                    ChipFlow {
                        Priority.entries.reversed().forEach { p ->
                            FilterChip(
                                p.label, selected = p in draft.priorities, height = 40.dp, sheetStyle = true,
                                onClick = { draft = draft.copy(priorities = draft.priorities.toggle(p)) },
                            )
                        }
                    }
                }
                Column {
                    SheetLabel("Takes at most")
                    ChipFlow {
                        COMMON_ESTIMATES.forEach { minutes ->
                            val on = draft.maxEstimateMinutes == minutes
                            FilterChip(
                                formatEstimate(minutes), selected = on, height = 40.dp, sheetStyle = true,
                                onClick = { draft = draft.copy(maxEstimateMinutes = if (on) null else minutes) },
                            )
                        }
                    }
                }
                if (board.ws.tags.isNotEmpty()) {
                    Column {
                        SheetLabel("Any of these tags")
                        ChipFlow {
                            board.ws.tags.sortedWith(tagOrder).forEach { tag ->
                                FilterChip(
                                    "@${tag.title}", selected = tag.id in draft.tags, height = 40.dp, sheetStyle = true,
                                    onClick = { draft = draft.copy(tags = draft.tags.toggle(tag.id)) },
                                )
                            }
                        }
                    }
                }
                Column {
                    SheetLabel("Order by")
                    Segmented(Order.entries.map { it.label }, Order.entries.indexOf(draft.order)) {
                        draft = draft.copy(order = Order.entries[it])
                    }
                }
                Spacer(Modifier.height(4.dp))
            }
            Row(Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 24.dp)) {
                PrimaryButton(
                    when (matching) {
                        0 -> "Nothing matches"
                        1 -> "Show 1 task"
                        else -> "Show $matching tasks"
                    },
                    onClick = { onApply(draft) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/**
 * M3 Expressive connected toggle button group: pill outer ends, crisp inner corners that
 * spring-morph into a full pill when selected.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun Segmented(options: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    val c = LocalColors.current
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
    ) {
        options.forEachIndexed { i, label ->
            val shapes = when (i) {
                0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                options.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
                else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
            }
            ToggleButton(
                checked = i == selected,
                onCheckedChange = { onSelect(i) },
                modifier = Modifier.weight(1f).height(46.dp),
                shapes = shapes,
                colors = ToggleButtonDefaults.colors(
                    containerColor = c.soft,
                    contentColor = c.ink,
                    checkedContainerColor = c.chipOnBg,
                    checkedContentColor = c.chipOnFg,
                ),
                contentPadding = PaddingValues(horizontal = 8.dp),
            ) {
                Text(label, style = Type.label, maxLines = 1)
            }
        }
    }
}

@Composable
internal fun LimitNote(text: String) {
    Text(text, style = Type.meta, color = LocalColors.current.urgentFg, modifier = Modifier.padding(top = 6.dp))
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun Field(
    value: String,
    onChange: (String) -> Unit,
    placeholder: String,
    style: TextStyle,
    modifier: Modifier = Modifier,
    singleLine: Boolean = true,
    minLines: Int = if (singleLine) 1 else 2,
    imeAction: ImeAction = ImeAction.Default,
    onImeAction: (() -> Unit)? = null,
    capitalization: KeyboardCapitalization = KeyboardCapitalization.Sentences,
) {
    val c = LocalColors.current
    var focused by remember { mutableStateOf(false) }
    val borderColor by animateColorAsState(
        targetValue = if (focused) c.focusAccent else Color.Transparent,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "fieldBorder",
    )

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        color = c.soft,
        border = if (borderColor != Color.Transparent) BorderStroke(1.5.dp, borderColor) else null,
    ) {
        Box(Modifier.padding(horizontal = 16.dp, vertical = 13.dp)) {
            if (value.isEmpty()) Text(placeholder, style = style, color = c.muted)
            BasicTextField(
                value = value,
                onValueChange = onChange,
                singleLine = singleLine,
                minLines = minLines,
                textStyle = style.copy(color = c.ink),
                cursorBrush = SolidColor(c.focusAccent),
                keyboardOptions = KeyboardOptions(capitalization = capitalization, imeAction = imeAction),
                keyboardActions = KeyboardActions(onAny = { onImeAction?.invoke() }),
                modifier = modifier
                    .fillMaxWidth()
                    .onFocusChanged { focused = it.isFocused }
                    .semantics { contentDescription = placeholder },
            )
        }
    }
}

/** "Nap until…": snooze presets as expressive segmented rows with distinct geometric badges. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun NapSheet(onPick: (NapChoice) -> Unit, onDismiss: () -> Unit) {
    val c = LocalColors.current
    val choices = remember { NapChoice.available() }
    val polygons = listOf(
        MaterialShapes.Sunny,
        MaterialShapes.Cookie4Sided,
        MaterialShapes.Clover4Leaf,
        MaterialShapes.Arch,
        MaterialShapes.Oval,
    )

    AlongsideSheet(onDismiss) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 20.dp)) {
            Text(
                "Nap until…",
                style = Type.sheetTitle,
                color = c.ink,
                modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 14.dp),
            )
            choices.forEachIndexed { index, choice ->
                val isSomeday = choice == NapChoice.Someday
                SegmentedListItem(
                    onClick = { onPick(choice) },
                    shapes = ListItemDefaults.segmentedShapes(index = index, count = choices.size),
                    modifier = Modifier.padding(horizontal = 16.dp),
                    colors = ListItemDefaults.segmentedColors(
                        containerColor = if (isSomeday) c.soft else c.card,
                        contentColor = c.ink,
                    ),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                    leadingContent = {
                        ExpressiveBadge(
                            polygon = if (isSomeday) MaterialShapes.Oval else polygons[index % polygons.size],
                            containerColor = if (isSomeday) c.lavender else c.peachContainer,
                            size = 40.dp,
                        ) {
                            Icon(
                                if (isSomeday) AppIcons.Moon else AppIcons.Calendar,
                                null,
                                Modifier.size(18.dp),
                                tint = if (isSomeday) c.ink else c.onPeachContainer,
                            )
                        }
                    },
                    trailingContent = {
                        Icon(AppIcons.ChevronRight, null, Modifier.size(18.dp), tint = c.muted)
                    },
                ) {
                    Column {
                        Text(choice.label, style = Type.rowTitle, color = c.ink)
                        Text(choice.hint(), style = Type.meta, color = c.muted)
                    }
                }
                if (index < choices.lastIndex) Spacer(Modifier.height(3.dp))
            }
        }
    }
}
