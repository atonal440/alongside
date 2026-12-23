package com.atonal440.alongside.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.toPath
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.center
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.graphics.shapes.Morph
import androidx.graphics.shapes.RoundedPolygon
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Tag as TagRow
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.TaskFacts
import com.atonal440.alongside.domain.dateLabel
import com.atonal440.alongside.domain.formatEstimate
import com.atonal440.alongside.domain.friendlyDay
import com.atonal440.alongside.domain.label
import com.atonal440.alongside.domain.projectColor
import com.atonal440.alongside.domain.recurrenceLabel
import com.atonal440.alongside.domain.standsOut
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.LocalThemePalette
import com.atonal440.alongside.ui.theme.Type
import kotlinx.coroutines.delay

/**
 * The hand-drawn pebble outline: CSS `border-radius: 52% 48% 55% 45% / 48% 55% 45% 52%`,
 * one elliptical corner per quadrant.
 */
fun pebblePath(size: Size, origin: Offset = Offset.Zero): Path {
    val (w, h) = size
    val k = 0.5523f
    val tl = Offset(.52f * w, .48f * h); val tr = Offset(.48f * w, .55f * h)
    val br = Offset(.55f * w, .45f * h); val bl = Offset(.45f * w, .52f * h)
    return Path().apply {
        moveTo(tl.x, 0f)
        cubicTo(tl.x + tr.x * k, 0f, w, tr.y - tr.y * k, w, tr.y)
        cubicTo(w, tr.y + br.y * k, w - br.x + br.x * k, h, w - br.x, h)
        cubicTo(w - br.x - bl.x * k, h, 0f, h - bl.y + bl.y * k, 0f, h - bl.y)
        cubicTo(0f, tl.y - tl.y * k, tl.x - tl.x * k, 0f, tl.x, 0f)
        close()
        translate(origin)
    }
}

object PebbleShape : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density) = Outline.Generic(pebblePath(size))
}

/** A Compose [Shape] driven by a live [Morph] between two normalized [MaterialShapes] polygons. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
class MorphShape(private val morph: Morph, private val progress: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val path = morph.toPath(progress.coerceIn(0f, 1f))
        val scaleMatrix = Matrix().apply { scale(x = size.width, y = size.height) }
        path.transform(scaleMatrix)
        path.translate(size.center - path.getBounds().center)
        return Outline.Generic(path)
    }
}

/**
 * Deterministic expressive polygon for each project so projects are instantly recognizable by
 * shape as well as color.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
fun projectPolygon(projectId: String?): RoundedPolygon {
    if (projectId == null) return MaterialShapes.Clover4Leaf
    val palette = listOf(
        MaterialShapes.Cookie4Sided,
        MaterialShapes.Clover4Leaf,
        MaterialShapes.Flower,
        MaterialShapes.Gem,
        MaterialShapes.PuffyDiamond,
        MaterialShapes.Sunny,
        MaterialShapes.Cookie6Sided,
        MaterialShapes.Arch,
    )
    var hash = 0
    for (ch in projectId) hash = hash * 31 + ch.code
    return palette[(hash and Int.MAX_VALUE) % palette.size]
}

/**
 * The completion control. Unchecked it sits as a tactile pebble outline; tapping triggers haptic
 * feedback and spring-morphs it into an electric-lime 9-sided cookie burst with a checkmark.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun PebbleCheck(
    label: String,
    done: Boolean,
    onComplete: () -> Unit,
    modifier: Modifier = Modifier,
    size: Dp = 28.dp,
    color: Color = LocalColors.current.ink,
) {
    val c = LocalColors.current
    val onLime = LocalThemePalette.current.light.ink
    val haptic = LocalHapticFeedback.current
    val interaction = remember { MutableInteractionSource() }
    val isHeld by interaction.collectIsPressedAsState()
    var triggered by remember { mutableStateOf(false) }
    val filled = done || triggered

    val morph = remember { Morph(MaterialShapes.Circle, MaterialShapes.Cookie9Sided) }
    val morphProgress by animateFloatAsState(
        targetValue = if (filled) 1f else 0f,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "pebbleMorph",
    )
    val fill by animateColorAsState(
        targetValue = if (filled) c.lime else Color.Transparent,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "pebbleFill",
    )
    val strokeColor by animateColorAsState(
        targetValue = if (filled) onLime else color.copy(alpha = 0.72f),
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "pebbleStroke",
    )
    val scale by animateFloatAsState(
        targetValue = when {
            triggered -> 1.18f
            isHeld && !done -> 0.88f
            else -> 1f
        },
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "pebbleScale",
    )
    val rotation by animateFloatAsState(
        targetValue = if (filled) 20f else 0f,
        animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
        label = "pebbleSpin",
    )
    val checkScale by animateFloatAsState(
        targetValue = if (filled) 1f else 0f,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "checkScale",
    )

    LaunchedEffect(triggered) {
        if (triggered) {
            delay(420)
            onComplete()
            triggered = false
        }
    }

    val shape = remember(morph, morphProgress) {
        if (morphProgress <= 0.01f) PebbleShape else MorphShape(morph, morphProgress)
    }

    Box(
        modifier
            .size(44.dp)
            .clip(CircleShape)
            .clickable(
                interactionSource = interaction,
                indication = null,
                enabled = !done,
                role = Role.Checkbox,
            ) {
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                triggered = true
            }
            .semantics { contentDescription = if (done) "Done: $label" else "Complete $label" },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .scale(scale)
                .size(size)
                .rotate(rotation)
                .background(fill, shape)
                .border(if (filled) 2.dp else 2.25.dp, strokeColor, shape),
            contentAlignment = Alignment.Center,
        ) {
            if (checkScale > 0.05f) {
                Icon(
                    AppIcons.Check,
                    contentDescription = null,
                    modifier = Modifier
                        .rotate(-rotation)
                        .scale(checkScale)
                        .size(size * 0.56f),
                    tint = onLime,
                )
            }
        }
    }
}

private val MarkLeftLeg = Path().apply { moveTo(30f, 80f); cubicTo(36f, 62f, 44f, 44f, 54f, 28f) }
private val MarkRightLeg = Path().apply { moveTo(78f, 80f); cubicTo(72f, 62f, 64f, 44f, 54f, 28f) }
private val MarkStroke = Stroke(width = 10f, cap = StrokeCap.Round)

/**
 * The Alongside mark: two paths leaning together like the legs of an A, with a dot underneath, on a tile in
 * the current palette's icon colors. Same drawing as the launcher icon (res/drawable/ic_launcher_fg_*.xml), cropped tighter.
 */
@Composable
fun AlongsideMark(modifier: Modifier = Modifier) {
    val palette = LocalThemePalette.current
    Canvas(modifier.clip(RoundedCornerShape(32)).background(palette.iconBg)) {
        val crop = 80f
        val s = size.minDimension / crop
        withTransform({
            scale(s, s, pivot = Offset.Zero)
            translate(-14f, -16.5f) // the mark spans y 23 to 90, so its middle is 56.5
        }) {
            drawPath(MarkLeftLeg, palette.iconInk, style = MarkStroke)
            drawPath(MarkRightLeg, palette.iconAccent, style = MarkStroke)
            drawCircle(palette.iconInk, radius = 8f, center = Offset(54f, 82f))
        }
    }
}

/** An expressive MaterialShapes badge wrapping an icon. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ExpressiveBadge(
    polygon: RoundedPolygon,
    containerColor: Color,
    modifier: Modifier = Modifier,
    size: Dp = 36.dp,
    content: @Composable () -> Unit,
) {
    Box(
        modifier.size(size).clip(polygon.toShape()).background(containerColor),
        contentAlignment = Alignment.Center,
    ) {
        content()
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SectionLabel(
    text: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    count: Int? = null,
    accent: Boolean = false,
) {
    val c = LocalColors.current
    Row(
        modifier.padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            if (accent) {
                ExpressiveBadge(MaterialShapes.Sunny, c.peachContainer, size = 24.dp) {
                    Icon(icon, null, Modifier.size(13.dp), tint = c.onPeachContainer)
                }
            } else {
                Icon(icon, null, Modifier.size(15.dp), tint = c.muted)
            }
        }
        Text(
            text.uppercase(),
            style = Type.section,
            color = if (accent) c.ink else c.muted,
        )
        if (count != null) {
            Text(
                "$count",
                style = Type.tag,
                color = if (accent) c.onPeachContainer else c.muted,
                modifier = Modifier
                    .clip(CircleShape)
                    .background(if (accent) c.peachContainer else c.soft)
                    .padding(horizontal = 8.dp, vertical = 2.dp),
            )
        }
    }
}

@Composable
fun Tag(text: String, bg: Color, fg: Color, modifier: Modifier = Modifier) {
    Text(
        text,
        style = Type.tag,
        color = fg,
        maxLines = 1,
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(bg)
            .padding(horizontal = 9.dp, vertical = 3.5.dp),
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ProjectDot(projectId: String?, size: Dp = 10.dp) {
    Box(
        Modifier
            .size(size)
            .clip(projectPolygon(projectId).toShape())
            .background(Color(projectColor(projectId))),
    )
}

@Composable
fun SubtaskSegments(done: Int, total: Int) {
    val c = LocalColors.current
    if (total in 1..6) {
        Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            repeat(total) { i ->
                Box(
                    Modifier
                        .size(14.dp, 6.dp)
                        .clip(CircleShape)
                        .background(if (i < done) c.focusAccent else c.segOff),
                )
            }
        }
    }
}

/**
 * Expressive morphing filter chip: full pill when unselected, spring-morphs to a crisp rounded
 * squircle when selected (or pressed) with smooth tonal color transitions.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun FilterChip(
    text: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    count: Int? = null,
    height: Dp = 40.dp,
    leading: @Composable (() -> Unit)? = null,
    sheetStyle: Boolean = false,
    showCheck: Boolean = true,
) {
    val c = LocalColors.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()

    val targetCorner = when {
        pressed -> 10.dp
        selected -> 13.dp
        else -> height / 2
    }
    val corner by animateDpAsState(
        targetValue = targetCorner,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "chipCorner",
    )
    val bg by animateColorAsState(
        targetValue = when {
            !selected && sheetStyle -> c.soft
            !selected -> c.card
            sheetStyle -> c.lavender
            else -> c.chipOnBg
        },
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "chipBg",
    )
    val fg by animateColorAsState(
        targetValue = if (selected && !sheetStyle) c.chipOnFg else c.ink,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "chipFg",
    )
    val borderColor by animateColorAsState(
        targetValue = when {
            selected && sheetStyle -> c.focusAccent
            selected -> Color.Transparent
            else -> c.line.copy(alpha = 0.65f)
        },
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "chipBorder",
    )
    val shape = RoundedCornerShape(corner)

    Surface(
        onClick = onClick,
        modifier = modifier.height(height),
        shape = shape,
        color = bg,
        contentColor = fg,
        border = if (borderColor != Color.Transparent) BorderStroke(1.25.dp, borderColor) else null,
        interactionSource = interaction,
    ) {
        Row(
            Modifier.padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (selected && sheetStyle && showCheck) {
                Icon(AppIcons.Check, null, Modifier.size(16.dp), tint = fg)
            }
            leading?.invoke()
            Text(text, style = Type.label, color = fg, maxLines = 1)
            if (count != null) {
                val badgeBg = if (selected && !sheetStyle) fg.copy(alpha = 0.16f) else c.soft
                Text(
                    "$count",
                    style = Type.tag,
                    color = fg.copy(alpha = if (selected) 0.92f else 0.72f),
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(if (sheetStyle && !selected) c.card else badgeBg)
                        .padding(horizontal = 6.dp, vertical = 1.5.dp),
                )
            }
        }
    }
}

/** High-emphasis expressive pill button that morphs to a squircle on press. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null,
) {
    val c = LocalColors.current
    Button(
        onClick = onClick,
        shapes = ButtonDefaults.shapes(
            shape = CircleShape,
            pressedShape = RoundedCornerShape(16.dp),
        ),
        modifier = modifier.height(56.dp),
        enabled = enabled,
        colors = ButtonDefaults.buttonColors(
            containerColor = c.peach,
            contentColor = c.onPeach,
            disabledContainerColor = c.peach.copy(alpha = 0.42f),
            disabledContentColor = c.onPeach.copy(alpha = 0.5f),
        ),
        contentPadding = PaddingValues(horizontal = 22.dp),
    ) {
        if (icon != null) {
            Icon(icon, null, Modifier.size(20.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, style = Type.button, maxLines = 1)
    }
}

/** Medium-emphasis expressive tonal pill button that morphs to a squircle on press. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun TonalButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null,
) {
    val c = LocalColors.current
    FilledTonalButton(
        onClick = onClick,
        shapes = ButtonDefaults.shapes(
            shape = CircleShape,
            pressedShape = RoundedCornerShape(16.dp),
        ),
        modifier = modifier.height(56.dp),
        enabled = enabled,
        colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = c.lavender,
            contentColor = c.ink,
        ),
        contentPadding = PaddingValues(horizontal = 20.dp),
    ) {
        if (icon != null) {
            Icon(icon, null, Modifier.size(19.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, style = Type.button, maxLines = 1)
    }
}

/** Outlined expressive pill button that morphs to a squircle on press. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OutlineButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null,
    destructive: Boolean = false,
) {
    val c = LocalColors.current
    OutlinedButton(
        onClick = onClick,
        shapes = ButtonDefaults.shapes(
            shape = CircleShape,
            pressedShape = RoundedCornerShape(16.dp),
        ),
        modifier = modifier.height(56.dp),
        enabled = enabled,
        border = BorderStroke(1.5.dp, if (destructive) c.urgentFg.copy(alpha = 0.55f) else c.line),
        colors = ButtonDefaults.outlinedButtonColors(
            contentColor = if (destructive) c.urgentFg else c.ink,
        ),
        contentPadding = PaddingValues(horizontal = 20.dp),
    ) {
        if (icon != null) {
            Icon(icon, null, Modifier.size(19.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, style = Type.button, maxLines = 1)
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun IconBtn(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    tint: Color = LocalColors.current.ink,
    size: Dp = 20.dp,
    tonal: Boolean = false,
    containerColor: Color? = null,
) {
    val c = LocalColors.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val corner by animateDpAsState(
        targetValue = if (pressed) 14.dp else 24.dp,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "iconBtnCorner",
    )
    val bg = containerColor ?: if (tonal) c.soft else Color.Transparent
    Surface(
        onClick = onClick,
        modifier = modifier.size(44.dp).semantics { contentDescription = label },
        shape = RoundedCornerShape(corner),
        color = bg,
        contentColor = tint,
        interactionSource = interaction,
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(icon, null, Modifier.size(size), tint = tint)
        }
    }
}

/** A folded group at the bottom of the list ("Napping until Thursday · 2"), styled as an expressive segmented item. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun FoldRow(
    icon: ImageVector,
    text: String,
    count: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    index: Int = 0,
    total: Int = 1,
) {
    val c = LocalColors.current
    SegmentedListItem(
        onClick = onClick,
        shapes = ListItemDefaults.segmentedShapes(index = index, count = total),
        modifier = modifier.padding(horizontal = 16.dp),
        colors = ListItemDefaults.segmentedColors(
            containerColor = c.soft,
            contentColor = c.ink,
        ),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
        leadingContent = {
            ExpressiveBadge(
                polygon = if (icon == AppIcons.Moon) MaterialShapes.Oval else MaterialShapes.Clover4Leaf,
                containerColor = c.surfaceHigh,
                size = 34.dp,
            ) {
                Icon(icon, null, Modifier.size(16.dp), tint = c.ink)
            }
        },
        trailingContent = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "$count",
                    style = Type.tag,
                    color = c.ink,
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(c.card)
                        .padding(horizontal = 9.dp, vertical = 3.dp),
                )
                Icon(AppIcons.ChevronRight, null, Modifier.size(18.dp), tint = c.muted)
            }
        },
    ) {
        Text(text, style = Type.label, color = c.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * One task in a segmented expressive card group: morphing pebble check, crisp bold title,
 * wrapping metadata pills, and spring-animated press corners. A task with unfinished steps has a
 * [StepCarousel] in place of the check; [onOpen] and [onComplete] get the id of the task or step that was tapped.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun TaskRow(
    facts: TaskFacts,
    projectTitle: String?,
    onOpen: (String) -> Unit,
    onComplete: (String) -> Unit,
    modifier: Modifier = Modifier,
    showProject: Boolean = true,
    index: Int = 0,
    count: Int = 1,
    emphasized: Boolean = false,
) {
    val c = LocalColors.current
    val task = facts.task
    val container = when {
        facts.isDone -> c.soft.copy(alpha = 0.72f)
        emphasized -> c.focusBg
        else -> c.card
    }
    val shapes = ListItemDefaults.segmentedShapes(index = index, count = count)

    if (facts.currentStep != null) {
        Surface(
            onClick = { onOpen(task.id) },
            shape = shapes.shape,
            color = container,
            contentColor = c.ink,
            modifier = modifier.padding(horizontal = 16.dp).fillMaxWidth(),
        ) {
            Column(Modifier.padding(top = 14.dp, bottom = 12.dp)) {
                Row(Modifier.padding(start = 16.dp, end = 14.dp)) {
                    TaskText(facts, projectTitle, showProject, emphasized, Modifier.weight(1f))
                    if (emphasized) FocusBadge()
                }
                StepCarousel(facts, onOpen, onComplete, Modifier.padding(top = 12.dp))
            }
        }
        return
    }

    SegmentedListItem(
        onClick = { onOpen(task.id) },
        shapes = shapes,
        modifier = modifier.padding(horizontal = 16.dp),
        colors = ListItemDefaults.segmentedColors(
            containerColor = container,
            contentColor = c.ink,
        ),
        verticalAlignment = Alignment.Top,
        contentPadding = PaddingValues(start = 6.dp, end = 14.dp, top = 10.dp, bottom = 12.dp),
        leadingContent = {
            PebbleCheck(
                label = task.title,
                done = facts.isDone,
                onComplete = { onComplete(task.id) },
                color = if (emphasized) c.focusAccent else c.ink,
            )
        },
        trailingContent = if (emphasized) {
            { FocusBadge(Modifier.padding(top = 8.dp)) }
        } else {
            null
        },
    ) {
        TaskText(facts, projectTitle, showProject, emphasized, Modifier.padding(top = 8.dp))
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun FocusBadge(modifier: Modifier = Modifier) {
    val c = LocalColors.current
    ExpressiveBadge(MaterialShapes.Sunny, c.peach.copy(alpha = 0.22f), modifier, size = 28.dp) {
        Icon(AppIcons.StarFilled, null, Modifier.size(14.dp), tint = c.peach)
    }
}

/** A row's title and the facts under it. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TaskText(facts: TaskFacts, projectTitle: String?, showProject: Boolean, emphasized: Boolean, modifier: Modifier = Modifier) {
    val c = LocalColors.current
    val task = facts.task
    Column(modifier) {
        Text(
            task.title,
            style = if (emphasized) Type.rowTitle.copy(fontSize = Type.rowTitle.fontSize * 1.04f) else Type.rowTitle,
            color = if (facts.isDone) c.muted else c.ink,
            textDecoration = if (facts.isDone) TextDecoration.LineThrough else null,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(7.dp))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            facts.dateLabel()?.let { label ->
                if (label.urgent) {
                    Tag(label.text, c.urgentBg, c.urgentFg)
                } else {
                    MetaText(label.text)
                }
            }
            if (facts.isNapping) {
                facts.deferUntil?.let {
                    MetaWithIcon(AppIcons.Moon, "Back ${friendlyDay(it.atZone(Clock.zone).toLocalDate())}")
                }
            }
            if (facts.isBlocked) MetaWithIcon(AppIcons.Lock, "Blocked")
            if (task.isPlan) Tag("Plan", c.planBg, c.planFg)
            PlanningMeta(task.priority, task.estimate_minutes, facts.tags)
            // The carousel below says it otherwise.
            if (facts.subtasks.isNotEmpty() && facts.currentStep == null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    SubtaskSegments(facts.subtasksDone, facts.subtasks.size)
                    MetaText("${facts.subtasksDone}/${facts.subtasks.size}")
                }
            }
            recurrenceLabel(task)?.let { MetaWithIcon(AppIcons.Repeat, it) }
            if (showProject) ProjectMeta(task.project_id, projectTitle)
        }
    }
}

/** [priority] in a color that says how pressing it is. */
@Composable
fun PriorityTag(priority: Priority, modifier: Modifier = Modifier, text: String = priority.label) {
    val c = LocalColors.current
    when (priority) {
        Priority.URGENT -> Tag(text, c.urgentBg, c.urgentFg, modifier)
        Priority.HIGH -> Tag(text, c.peachContainer, c.onPeachContainer, modifier)
        else -> Tag(text, c.soft, c.muted, modifier)
    }
}

/** Priority, estimate and tags in a list row; a normal or unset priority is left out. */
@Composable
fun PlanningMeta(priority: Priority, estimateMinutes: Int?, tags: List<TagRow>) {
    if (priority.standsOut) PriorityTag(priority)
    estimateMinutes?.let { MetaWithIcon(AppIcons.Clock, formatEstimate(it)) }
    tags.take(ROW_TAGS).forEach { MetaText("@${it.title}") }
    if (tags.size > ROW_TAGS) MetaText("+${tags.size - ROW_TAGS} tags")
}

private const val ROW_TAGS = 3

@Composable
private fun MetaText(text: String) {
    Text(text, style = Type.meta, color = LocalColors.current.muted)
}

@Composable
private fun MetaWithIcon(icon: ImageVector, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Icon(icon, null, Modifier.size(13.5.dp), tint = LocalColors.current.muted)
        MetaText(text)
    }
}

@Composable
fun ProjectMeta(projectId: String?, title: String?) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (title != null) ProjectDot(projectId, size = 9.dp)
        MetaText(title ?: "Inbox")
    }
}
