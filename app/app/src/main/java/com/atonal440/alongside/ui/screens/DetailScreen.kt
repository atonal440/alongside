package com.atonal440.alongside.ui.screens

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.graphics.shapes.Morph
import androidx.graphics.shapes.RoundedPolygon
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.TaskFacts
import com.atonal440.alongside.domain.TemporalPoint
import com.atonal440.alongside.domain.dateLabel
import com.atonal440.alongside.domain.displayDate
import com.atonal440.alongside.domain.friendlyDay
import com.atonal440.alongside.domain.friendlyTime
import com.atonal440.alongside.domain.recurrenceLabel
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.ExpressiveBadge
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.MorphShape
import com.atonal440.alongside.ui.components.PebbleCheck
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.ProjectDot
import com.atonal440.alongside.ui.components.SectionLabel
import com.atonal440.alongside.ui.components.Tag
import com.atonal440.alongside.ui.components.TonalButton
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import java.time.Instant

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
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
    onEditSeries: (String) -> Unit = {},
) {
    val c = LocalColors.current
    val facts = board.facts(taskId)
    if (facts == null) {
        Column(Modifier.fillMaxSize().background(c.ground).statusBarsPadding()) {
            IconBtn(AppIcons.Back, "Back", onBack, Modifier.padding(12.dp), tonal = true)
            EmptyNote("This task isn't here any more.")
        }
        return
    }
    val task = facts.task
    val project = board.ws.project(task.project_id)
    val parent = task.parent_id?.let { board.ws.task(it) }
    var menu by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().background(c.ground).statusBarsPadding().navigationBarsPadding()) {
        // Expressive top bar with tonal back button, morphing Focus toggle, and menu.
        Row(
            Modifier.padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            IconBtn(AppIcons.Back, "Back", onBack, tonal = true)
            Spacer(Modifier.weight(1f))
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
                    if (!facts.isSomeday && !facts.isDone) {
                        DropdownMenuItem(
                            text = { Text("Move to someday", style = Type.label) },
                            leadingIcon = { Icon(AppIcons.Moon, null, Modifier.size(18.dp)) },
                            onClick = { menu = false; onSomeday() },
                        )
                    }
                    board.ws.duty(task.duty_id)?.let { series ->
                        DropdownMenuItem(
                            text = { Text("Edit repeat", style = Type.label) },
                            leadingIcon = { Icon(AppIcons.Repeat, null, Modifier.size(18.dp)) },
                            onClick = { menu = false; onEditSeries(series.id) },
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

            Text(
                task.title,
                style = Type.title,
                color = c.ink,
                textDecoration = if (facts.isDone) TextDecoration.LineThrough else null,
                modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 10.dp),
            )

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
                Row(
                    Modifier
                        .clip(CircleShape)
                        .background(c.card)
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (project != null) ProjectDot(project.id, 10.dp)
                    Text(project?.title ?: "Inbox", style = Type.tag, color = c.ink)
                }
            }

            val next = facts.subtasks.firstOrNull { !it.isDone }
            if (task.kickoff_note != null || next != null) KickoffCard(task.kickoff_note, next)

            if (facts.subtasks.isNotEmpty()) {
                SectionLabel("Subtasks", count = facts.subtasks.size)
                val subtaskProgress by animateFloatAsState(
                    targetValue = facts.subtasksDone.toFloat() / facts.subtasks.size.coerceAtLeast(1),
                    animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
                    label = "subtaskProgress",
                )
                Column(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 10.dp)) {
                    Row(
                        Modifier.fillMaxWidth().padding(bottom = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "${facts.subtasksDone} of ${facts.subtasks.size} complete",
                            style = Type.meta,
                            color = c.muted,
                        )
                        if (facts.subtasksDone == facts.subtasks.size) {
                            Tag("All set", c.limeContainer, c.onLimeContainer)
                        }
                    }
                    LinearWavyProgressIndicator(
                        progress = { subtaskProgress },
                        modifier = Modifier.fillMaxWidth(),
                        color = if (facts.subtasksDone == facts.subtasks.size) c.lime else c.focusAccent,
                        trackColor = c.segOff,
                    )
                }
                facts.subtasks.forEachIndexed { index, sub ->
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
                            PebbleCheck(sub.title, done = sub.isDone, onComplete = { onComplete(sub.id) })
                        },
                        trailingContent = if (isNext) {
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

            val details = detailFacts(facts) + listOfNotNull(
                task.notes?.takeIf { it.isNotBlank() }?.let { DetailFact(AppIcons.Notes, "Notes", it, MaterialShapes.Arch) },
            )
            if (details.isNotEmpty()) {
                SectionLabel("The details")
                details.forEachIndexed { index, fact ->
                    // Read-only facts: the non-clickable overload, so they don't ripple or read as buttons.
                    SegmentedListItem(
                        shapes = ListItemDefaults.segmentedShapes(index = index, count = details.size),
                        modifier = Modifier.padding(horizontal = 16.dp),
                        colors = ListItemDefaults.segmentedColors(
                            containerColor = c.card,
                            contentColor = c.ink,
                        ),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                        leadingContent = {
                            ExpressiveBadge(fact.polygon, c.soft, size = 38.dp) {
                                Icon(fact.icon, null, Modifier.size(18.dp), tint = c.ink)
                            }
                        },
                    ) {
                        Column {
                            Text(fact.label, style = Type.meta, color = c.muted)
                            Spacer(Modifier.height(2.dp))
                            Text(fact.value, style = Type.rowTitle.copy(fontSize = Type.body.fontSize), color = c.ink)
                        }
                    }
                    if (index < details.lastIndex) Spacer(Modifier.height(3.dp))
                }
            }
            Spacer(Modifier.height(24.dp))
        }

        if (!facts.isDone) {
            Row(
                Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 20.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                PrimaryButton(
                    text = "Mark done",
                    icon = AppIcons.Check,
                    onClick = { onComplete(task.id) },
                    modifier = Modifier.weight(1f),
                )
                if (facts.isDeferred) {
                    TonalButton("Wake it up", icon = AppIcons.Sun, onClick = onWake)
                } else {
                    TonalButton("Nap until…", icon = AppIcons.Moon, onClick = onNap)
                }
            }
        }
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
private fun KickoffCard(note: String?, next: Task?) {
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
                Text("KICKOFF NOTE", style = Type.section, color = c.noteAccent)
            }
            Text(note, style = Type.note, color = c.noteFg, modifier = Modifier.padding(top = 12.dp))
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
                    Text(it, style = Type.body, color = c.noteFg, modifier = Modifier.padding(top = 6.dp))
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
)

private fun dayAndTime(at: Instant, allDay: Boolean): String {
    val day = friendlyDay(at.atZone(Clock.zone).toLocalDate(), withDayNumber = true)
    return if (allDay) day else "$day, ${friendlyTime(at)}"
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
private fun detailFacts(f: TaskFacts): List<DetailFact> = buildList {
    f.target?.let { add(DetailFact(AppIcons.Calendar, "Aiming for", dayAndTime(it, f.targetAllDay), MaterialShapes.Cookie4Sided)) }
    f.deadlinePoint?.let { point ->
        val day = friendlyDay(point.displayDate(), withDayNumber = true)
        val text = if (point is TemporalPoint.At) "$day, ${friendlyTime(point.at, point.zone)}" else day
        add(DetailFact(AppIcons.Flag, "Deadline", text, MaterialShapes.SoftBurst))
    }
    f.opensAt?.let { if (f.notYetOpen) add(DetailFact(AppIcons.Lock, "Opens", dayAndTime(it, false), MaterialShapes.Clover4Leaf)) }
    if (f.isNapping) f.deferUntil?.let { add(DetailFact(AppIcons.Moon, "Napping until", dayAndTime(it, false), MaterialShapes.Oval)) }
    recurrenceLabel(f.task)?.let { add(DetailFact(AppIcons.Repeat, "Repeats", it, MaterialShapes.Cookie6Sided)) }
}
