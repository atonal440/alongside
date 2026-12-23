package com.atonal440.alongside.widget

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily
import android.os.Build
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.res.ResourcesCompat
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider as GlanceColorProvider
import androidx.glance.appwidget.GlanceAppWidgetManager
import com.atonal440.alongside.MainActivity
import com.atonal440.alongside.R
import com.atonal440.alongside.appearance.ThemeStore
import com.atonal440.alongside.data.Repository
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.TaskFacts
import com.atonal440.alongside.domain.dateLabel
import com.atonal440.alongside.domain.projectColor
import com.atonal440.alongside.domain.recurrenceLabel
import java.time.temporal.ChronoUnit
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

object AlongsideWidgets {
    suspend fun updateAll(context: Context) {
        runCatching {
            val manager = GlanceAppWidgetManager(context)
            if (manager.getGlanceIds(ReadyWidget::class.java).isNotEmpty()) ReadyWidget().updateAll(context)
            if (manager.getGlanceIds(FocusWidget::class.java).isNotEmpty()) FocusWidget().updateAll(context)
            if (manager.getGlanceIds(TodayWidget::class.java).isNotEmpty()) TodayWidget().updateAll(context)
        }
    }
}

@Composable
private fun rememberWidgetBoard(repo: Repository): Board {
    val board by repo.board.collectAsState()
    val today = Clock.today()
    return remember(board, today) {
        if (board.now.atZone(Clock.zone).toLocalDate() == today) board else Board(board.ws)
    }
}

private fun fixedColor(color: Color) = ColorProvider(day = color, night = color)

/** The widgets' colors for the current palette and mode, provided around every widget's content (see [WidgetColors]). */
private object W {
    val ground: GlanceColorProvider @Composable get() = LocalWidgetColors.current.ground
    val card: GlanceColorProvider @Composable get() = LocalWidgetColors.current.card
    val softBg: GlanceColorProvider @Composable get() = LocalWidgetColors.current.softBg
    val ink: GlanceColorProvider @Composable get() = LocalWidgetColors.current.ink
    val muted: GlanceColorProvider @Composable get() = LocalWidgetColors.current.muted
    val focusBg: GlanceColorProvider @Composable get() = LocalWidgetColors.current.focusBg
    val focusAccent: GlanceColorProvider @Composable get() = LocalWidgetColors.current.focusAccent
    val urgentBg: GlanceColorProvider @Composable get() = LocalWidgetColors.current.urgentBg
    val urgentFg: GlanceColorProvider @Composable get() = LocalWidgetColors.current.urgentFg
    val peach: GlanceColorProvider @Composable get() = LocalWidgetColors.current.peach
    val onPeach: GlanceColorProvider @Composable get() = LocalWidgetColors.current.onPeach
    val lime: GlanceColorProvider @Composable get() = LocalWidgetColors.current.lime
    val limeContainer: GlanceColorProvider @Composable get() = LocalWidgetColors.current.limeContainer
    val onLimeContainer: GlanceColorProvider @Composable get() = LocalWidgetColors.current.onLimeContainer
    val nav: GlanceColorProvider @Composable get() = LocalWidgetColors.current.nav
    val navFg: GlanceColorProvider @Composable get() = LocalWidgetColors.current.navFg
    val darkInk: GlanceColorProvider @Composable get() = LocalWidgetColors.current.darkInk
    val focusActionBg: GlanceColorProvider @Composable get() = LocalWidgetColors.current.focusActionBg
    val focusActionFg: GlanceColorProvider @Composable get() = LocalWidgetColors.current.focusActionFg
}

val TaskIdKey = ActionParameters.Key<String>("taskId")

/** Completes a task straight from the home screen. */
class CompleteTaskAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val id = parameters[TaskIdKey] ?: return
        val repo = Repository.get(context)
        repo.complete(id)
        // The process may be reclaimed once this returns, so send it now rather than in the background.
        repo.refresh()
    }
}

private fun openApp(context: Context, taskId: String? = null, newTask: Boolean = false) =
    actionStartActivity(
        Intent(context, MainActivity::class.java)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .apply {
                if (newTask) putExtra(MainActivity.EXTRA_NEW_TASK, true)
                if (taskId != null) {
                    putExtra(MainActivity.EXTRA_TASK_ID, taskId)
                    // Distinct data so each row's PendingIntent isn't collapsed into one.
                    data = android.net.Uri.parse("alongside://task/$taskId")
                }
                if (newTask) data = android.net.Uri.parse("alongside://new")
            },
    )

/** Wraps a widget's content in the colors for the saved theme choices and today's date. */
@Composable
private fun Themed(content: @Composable () -> Unit) {
    val context = LocalContext.current
    val prefs by remember(context) { ThemeStore.state(context) }.collectAsState()
    val today = Clock.today()
    val colors = remember(prefs, today) { WidgetColors.of(context, prefs, today) }
    CompositionLocalProvider(LocalWidgetColors provides colors, content = content)
}

private fun style(size: TextUnit, color: GlanceColorProvider, bold: Boolean = false) =
    TextStyle(color = color, fontSize = size, fontWeight = if (bold) FontWeight.Bold else FontWeight.Medium)

/** The check of a task, or how many of its steps are done while it can't be finished; a tap on that opens it, like the rest of the card. */
@Composable
private fun Pebble(facts: TaskFacts, size: Dp = 22.dp) {
    if (facts.currentStep != null) {
        Box(GlanceModifier.size(40.dp).semantics { contentDescription = "${facts.subtasksDone} of ${facts.steps.size} steps done" }, contentAlignment = Alignment.Center) {
            Text("${facts.subtasksDone}/${facts.steps.size}", style = style(12.sp, W.focusAccent, bold = true), maxLines = 1)
        }
        return
    }
    Box(
        GlanceModifier.size(40.dp)
            .clickable(actionRunCallback<CompleteTaskAction>(actionParametersOf(TaskIdKey to facts.task.id)))
            .semantics { contentDescription = "Complete ${facts.task.title}" },
        contentAlignment = Alignment.Center,
    ) {
        Image(
            ImageProvider(R.drawable.ic_widget_pebble),
            contentDescription = null,
            modifier = GlanceModifier.size(size),
            colorFilter = ColorFilter.tint(if (facts.isFocused) W.focusAccent else W.ink),
        )
    }
}

@Composable
private fun PillTag(
    text: String,
    bg: androidx.glance.unit.ColorProvider,
    fg: androidx.glance.unit.ColorProvider,
    leadingRes: Int? = null,
) {
    Row(
        GlanceModifier.background(bg).cornerRadius(12.dp).padding(horizontal = 8.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leadingRes != null) {
            Image(
                ImageProvider(leadingRes),
                contentDescription = null,
                modifier = GlanceModifier.size(11.dp),
                colorFilter = ColorFilter.tint(fg),
            )
            Spacer(GlanceModifier.width(4.dp))
        }
        Text(text, style = style(11.5.sp, fg, bold = true), maxLines = 1)
    }
}

/**
 * Widgets render from the cache straight away and, when it's stale, pull from the worker in the
 * background; the pull's publish then redraws them. The age check keeps the redraw that follows
 * a pull from triggering another one.
 */
private suspend fun loadedRepo(context: Context) = Repository.get(context).also {
    it.ensureLoaded()
    it.refreshIfStale(maxAgeMillis = 15 * 60 * 1000L)
}

// Fixed heights the Ready widget lays out with, shared by the layout and its row count.
private val CompactHeaderHeight = 60.dp
private val TallHeaderHeight = 52.dp
private val CompactCardHeight = 44.dp
private val TallCardHeight = 56.dp
private val CardGap = 4.dp
private val CompactListBottom = 10.dp
private val SectionHeaderHeight = 26.dp
private val ReadyFooterHeight = 62.dp

// ---------------------------------------------------------------------------------------------
// Ready now: contained expressive cards on the cool lavender ground.
// 4x2 shows the top ready tasks; taller sizes split into Focus / Today / Up next with a dock footer.

class ReadyWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val repo = loadedRepo(context)
        provideContent {
            val board = rememberWidgetBoard(repo)
            Themed { ReadyContent(board) }
        }
    }
}

class ReadyWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = ReadyWidget()
}

@Composable
private fun ReadyContent(board: Board) {
    val context = LocalContext.current
    val size = LocalSize.current
    val tall = size.height >= 240.dp
    val ready = board.facts.filter { it.isReady }.sortedWith(Board.SOONEST)
    // Every block below has a fixed height, so the row count is worked out from the same numbers the layout uses
    // and the last card is never clipped.
    val headerHeight = if (tall) TallHeaderHeight else CompactHeaderHeight
    val cardHeight = if (tall) TallCardHeight else CompactCardHeight
    val listChrome = if (tall) ReadyFooterHeight + SectionHeaderHeight * 2 else CompactListBottom
    val capacity = ((size.height - headerHeight - listChrome + CardGap) / (cardHeight + CardGap)).toInt().coerceAtLeast(1)

    Column(
        GlanceModifier.fillMaxSize().appWidgetBackground().background(W.ground).cornerRadius(28.dp),
    ) {
        // Expressive header with AlongsideMark, title, count pill, and compact peach FAB.
        Row(
            GlanceModifier.fillMaxWidth()
                .height(headerHeight)
                .padding(start = 14.dp, end = 10.dp, top = 12.dp, bottom = 8.dp)
                .clickable(openApp(context)),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Image(
                ImageProvider(R.drawable.ic_widget_mark),
                contentDescription = null,
                modifier = GlanceModifier.size(if (tall) 28.dp else 24.dp),
            )
            Spacer(GlanceModifier.width(9.dp))
            Text(
                if (tall) "Alongside" else "Ready now",
                style = style(if (tall) 19.sp else 17.sp, W.ink, bold = true),
                maxLines = 1,
            )
            Spacer(GlanceModifier.width(8.dp))
            PillTag(
                text = "${ready.size}",
                bg = if (ready.isEmpty()) W.limeContainer else W.focusBg,
                fg = if (ready.isEmpty()) W.onLimeContainer else W.focusAccent,
            )
            Spacer(GlanceModifier.defaultWeight())
            if (!tall) AddButton(context, compact = true)
        }

        if (ready.isEmpty()) {
            ReadyEmptyCard(context, GlanceModifier.defaultWeight().fillMaxWidth())
            // The tall size has no Add button in its header, so it keeps the footer dock even when nothing is ready.
            if (tall) ReadyFooter(context, board, hiddenReady = 0)
        } else if (!tall) {
            Column(
                GlanceModifier.defaultWeight().fillMaxWidth().padding(horizontal = 10.dp),
            ) {
                ready.take(capacity).forEachIndexed { index, facts ->
                    if (index > 0) Spacer(GlanceModifier.height(CardGap))
                    CompactTaskCard(facts, context)
                }
            }
            Spacer(GlanceModifier.height(CompactListBottom))
        } else {
            val today = Clock.today()
            val (now, later) = ready.partition { f ->
                f.isFocused || f.isOverdue || f.targetDay?.let { !it.isAfter(today) } == true ||
                    f.deadlinePoint?.let { ChronoUnit.DAYS.between(today, f.deadline!!.atZone(Clock.zone).toLocalDate()) <= 1 } == true
            }
            var room = capacity
            Column(GlanceModifier.defaultWeight().fillMaxWidth().padding(horizontal = 10.dp)) {
                if (now.isNotEmpty()) {
                    val hasFocused = now.any { it.isFocused }
                    SectionHeader(if (hasFocused) "Focus & today" else "Today", sunny = hasFocused)
                    now.take(room).forEachIndexed { index, facts ->
                        if (index > 0) Spacer(GlanceModifier.height(CardGap))
                        TallTaskCard(facts, board, context)
                    }
                    room -= now.size.coerceAtMost(room)
                }
                if (later.isNotEmpty() && room > 0) {
                    SectionHeader(if (now.isEmpty()) "Ready now" else "Up next", sunny = false)
                    later.take(room).forEachIndexed { index, facts ->
                        if (index > 0) Spacer(GlanceModifier.height(CardGap))
                        TallTaskCard(facts, board, context)
                    }
                }
            }
            ReadyFooter(context, board, hiddenReady = (ready.size - capacity).coerceAtLeast(0))
        }
    }
}

/** Expressive bottom dock bar mirroring AlongsideApp's dark-ink dock + peach FAB, for the tall Ready widget. */
@Composable
private fun ReadyFooter(context: Context, board: Board, hiddenReady: Int) {
    val (doneToday, leftToday) = board.todayProgress()
    val totalToday = doneToday + leftToday
    val hidden = hiddenReady + board.counts.napping + board.counts.waiting
    val footerCopy = when {
        totalToday > 0 -> "$doneToday/$totalToday today" + if (hidden > 0) " · +$hidden" else ""
        hidden > 0 -> "$hidden napping or later"
        else -> "All caught up"
    }
    Row(
        GlanceModifier.fillMaxWidth().height(ReadyFooterHeight).padding(start = 10.dp, end = 10.dp, top = 8.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            GlanceModifier.defaultWeight()
                .height(44.dp)
                .background(W.nav)
                .cornerRadius(22.dp)
                .padding(horizontal = 14.dp)
                .clickable(openApp(context)),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                GlanceModifier.size(8.dp)
                    .background(if (totalToday > 0 && leftToday == 0) W.lime else W.peach)
                    .cornerRadius(4.dp),
            ) {}
            Spacer(GlanceModifier.width(8.dp))
            Text(footerCopy, style = style(12.5.sp, W.navFg, bold = true), maxLines = 1)
        }
        Spacer(GlanceModifier.width(8.dp))
        AddButton(context, compact = false)
    }
}

@Composable
private fun ReadyEmptyCard(context: Context, modifier: GlanceModifier) {
    Box(
        modifier.padding(horizontal = 10.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            GlanceModifier.fillMaxWidth()
                .background(W.card)
                .cornerRadius(20.dp)
                .padding(horizontal = 14.dp, vertical = 14.dp)
                .clickable(openApp(context)),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(GlanceModifier.size(36.dp), contentAlignment = Alignment.Center) {
                Image(
                    ImageProvider(R.drawable.ic_widget_cookie),
                    contentDescription = null,
                    modifier = GlanceModifier.size(36.dp),
                    colorFilter = ColorFilter.tint(W.lime),
                )
                Image(
                    ImageProvider(R.drawable.ic_widget_check),
                    contentDescription = null,
                    modifier = GlanceModifier.size(18.dp),
                    colorFilter = ColorFilter.tint(W.darkInk),
                )
            }
            Spacer(GlanceModifier.width(12.dp))
            Column {
                Text("All clear", style = style(15.sp, W.ink, bold = true), maxLines = 1)
                Text("Nothing ready right now.", style = style(12.5.sp, W.muted), maxLines = 1)
            }
        }
    }
}

@Composable
private fun SectionHeader(text: String, sunny: Boolean) {
    Row(
        GlanceModifier.height(SectionHeaderHeight).padding(start = 6.dp, top = 6.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (sunny) {
            Image(
                ImageProvider(R.drawable.ic_widget_sunny),
                contentDescription = null,
                modifier = GlanceModifier.size(12.dp),
                colorFilter = ColorFilter.tint(W.focusAccent),
            )
            Spacer(GlanceModifier.width(5.dp))
        }
        Text(
            text.uppercase(),
            style = style(11.sp, if (sunny) W.focusAccent else W.muted, bold = true),
            maxLines = 1,
        )
    }
}

@Composable
private fun AddButton(context: Context, compact: Boolean) {
    if (compact) {
        Box(
            GlanceModifier.size(38.dp)
                .background(W.peach)
                .cornerRadius(14.dp)
                .clickable(openApp(context, newTask = true))
                .semantics { contentDescription = "New task" },
            contentAlignment = Alignment.Center,
        ) {
            Image(
                ImageProvider(R.drawable.ic_widget_plus),
                contentDescription = null,
                modifier = GlanceModifier.size(20.dp),
                colorFilter = ColorFilter.tint(W.onPeach),
            )
        }
    } else {
        Row(
            GlanceModifier.height(44.dp)
                .background(W.peach)
                .cornerRadius(22.dp)
                .padding(start = 14.dp, end = 18.dp)
                .clickable(openApp(context, newTask = true)),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Image(
                ImageProvider(R.drawable.ic_widget_plus),
                contentDescription = null,
                modifier = GlanceModifier.size(18.dp),
                colorFilter = ColorFilter.tint(W.onPeach),
            )
            Spacer(GlanceModifier.width(5.dp))
            Text("Add", style = style(14.sp, W.onPeach, bold = true))
        }
    }
}

@Composable
private fun CompactTaskCard(f: TaskFacts, context: Context) {
    val bg = if (f.isFocused) W.focusBg else W.card
    Row(
        GlanceModifier.fillMaxWidth()
            .height(CompactCardHeight)
            .background(bg)
            .cornerRadius(16.dp)
            .padding(start = 2.dp, end = 12.dp)
            .clickable(openApp(context, taskId = f.task.id)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Pebble(f, size = 20.dp)
        Text(
            f.task.title,
            style = style(14.5.sp, W.ink, bold = f.isFocused),
            maxLines = 1,
            modifier = GlanceModifier.defaultWeight(),
        )
        val label = f.dateLabel(short = true)
        when {
            label != null -> Box(GlanceModifier.padding(start = 6.dp)) {
                if (label.urgent) {
                    PillTag(label.text, W.urgentBg, W.urgentFg)
                } else {
                    PillTag(label.text, W.softBg, W.muted)
                }
            }
            recurrenceLabel(f.task) != null -> Box(GlanceModifier.padding(start = 6.dp)) {
                PillTag(recurrenceLabel(f.task)!!, W.softBg, W.muted, leadingRes = R.drawable.ic_widget_repeat)
            }
            f.isFocused -> Box(GlanceModifier.padding(start = 6.dp)) {
                Image(
                    ImageProvider(R.drawable.ic_widget_sunny),
                    contentDescription = null,
                    modifier = GlanceModifier.size(16.dp),
                    colorFilter = ColorFilter.tint(W.peach),
                )
            }
        }
    }
}

@Composable
private fun TallTaskCard(f: TaskFacts, board: Board, context: Context) {
    val bg = if (f.isFocused) W.focusBg else W.card
    Row(
        GlanceModifier.fillMaxWidth()
            .height(TallCardHeight)
            .background(bg)
            .cornerRadius(16.dp)
            .padding(start = 2.dp, end = 12.dp)
            .clickable(openApp(context, taskId = f.task.id)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Pebble(f, size = 22.dp)
        Column(GlanceModifier.defaultWeight()) {
            Text(f.task.title, style = style(14.5.sp, W.ink, bold = true), maxLines = 1)
            Row(GlanceModifier.padding(top = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                f.dateLabel(short = true)?.let { label ->
                    if (label.urgent) {
                        PillTag(label.text, W.urgentBg, W.urgentFg)
                    } else {
                        Text(label.text, style = style(12.sp, W.muted))
                    }
                    Spacer(GlanceModifier.width(7.dp))
                }
                val project = board.ws.project(f.task.project_id)
                if (project != null) {
                    Box(
                        GlanceModifier.size(8.dp)
                            .background(fixedColor(Color(projectColor(project.id))))
                            .cornerRadius(4.dp),
                    ) {}
                    Spacer(GlanceModifier.width(5.dp))
                }
                val extra = buildList {
                    add(project?.title ?: "Inbox")
                    recurrenceLabel(f.task)?.let(::add)
                    if (f.steps.isNotEmpty() && f.currentStep == null) add("${f.subtasksDone}/${f.steps.size}")
                }
                Text(extra.joinToString(" · "), style = style(12.sp, W.muted), maxLines = 1)
            }
        }
        if (f.isFocused) {
            Spacer(GlanceModifier.width(6.dp))
            Box(GlanceModifier.size(24.dp), contentAlignment = Alignment.Center) {
                Image(
                    ImageProvider(R.drawable.ic_widget_sunny),
                    contentDescription = null,
                    modifier = GlanceModifier.size(24.dp),
                    colorFilter = ColorFilter.tint(W.peach),
                )
                Image(
                    ImageProvider(R.drawable.ic_widget_star),
                    contentDescription = null,
                    modifier = GlanceModifier.size(11.dp),
                    colorFilter = ColorFilter.tint(W.onPeach),
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Focus: one task, bold and tactile, with a Sunny badge and scalloped Cookie complete button.

class FocusWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val repo = loadedRepo(context)
        provideContent {
            val board = rememberWidgetBoard(repo)
            Themed { FocusContent(board) }
        }
    }
}

class FocusWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = FocusWidget()
}

@Composable
private fun FocusContent(board: Board) {
    val context = LocalContext.current
    val size = LocalSize.current
    val wide = size.width >= 220.dp
    val tall = size.height >= 200.dp
    val f = board.headline()

    Column(
        GlanceModifier.fillMaxSize()
            .appWidgetBackground()
            .background(W.focusBg)
            .cornerRadius(28.dp)
            .padding(14.dp)
            .clickable(openApp(context, taskId = f?.task?.id)),
    ) {
        // Eyebrow row with expressive Sunny starburst badge.
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(GlanceModifier.size(24.dp), contentAlignment = Alignment.Center) {
                Image(
                    ImageProvider(R.drawable.ic_widget_sunny),
                    contentDescription = null,
                    modifier = GlanceModifier.size(24.dp),
                    colorFilter = ColorFilter.tint(if (f?.isFocused == true) W.peach else W.card),
                )
                Image(
                    ImageProvider(R.drawable.ic_widget_star),
                    contentDescription = null,
                    modifier = GlanceModifier.size(11.dp),
                    colorFilter = ColorFilter.tint(if (f?.isFocused == true) W.onPeach else W.focusAccent),
                )
            }
            Spacer(GlanceModifier.width(7.dp))
            Text(
                if (f?.isFocused == true) "FOCUS" else "UP NEXT",
                style = style(11.5.sp, W.focusAccent, bold = true),
                maxLines = 1,
            )
            if (wide && f != null && f.subtasks.isNotEmpty()) {
                Spacer(GlanceModifier.defaultWeight())
                PillTag("${f.subtasksDone}/${f.subtasks.size} steps", W.card, W.ink)
            }
        }

        Spacer(GlanceModifier.height(10.dp))

        if (f == null) {
            Text("All clear for now", style = style(18.sp, W.ink, bold = true), maxLines = 2)
            Spacer(GlanceModifier.defaultWeight())
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Enjoy the quiet.", style = style(12.5.sp, W.muted), modifier = GlanceModifier.defaultWeight(), maxLines = 1)
                AddButton(context, compact = true)
            }
            return@Column
        }

        // The text takes only the height left over, so a long title or kickoff note is cut off here instead of
        // pushing the Complete button off the bottom of the widget.
        Column(GlanceModifier.defaultWeight().fillMaxWidth()) {
            Text(
                f.task.title,
                style = style(if (wide) 20.sp else 18.sp, W.ink, bold = true),
                // The button finishes the current step, so there must be room to say which.
                maxLines = if (tall) 4 else if (f.currentStep != null) 1 else 3,
            )

            f.currentStep?.let {
                Spacer(GlanceModifier.height(6.dp))
                Text("Step ${f.steps.indexOf(it) + 1}: ${it.task.title}", style = style(13.5.sp, W.focusAccent, bold = true), maxLines = if (tall) 2 else 1)
            }

            if ((wide || tall) && !f.task.kickoff_note.isNullOrBlank()) {
                Spacer(GlanceModifier.height(6.dp))
                Text(
                    f.task.kickoff_note,
                    style = style(12.5.sp, W.muted),
                    maxLines = if (tall) 2 else 1,
                )
            }
        }
        Spacer(GlanceModifier.height(8.dp))

        // Bottom row: context pill + scalloped Cookie complete action.
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            val date = f.dateLabel(short = true)
            val project = board.ws.project(f.task.project_id)
            if (date != null && date.urgent) {
                PillTag(date.text, W.urgentBg, W.urgentFg)
            } else {
                Row(
                    GlanceModifier.background(W.card).cornerRadius(12.dp).padding(horizontal = 9.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (project != null) {
                        Box(
                            GlanceModifier.size(7.dp)
                                .background(fixedColor(Color(projectColor(project.id))))
                                .cornerRadius(4.dp),
                        ) {}
                        Spacer(GlanceModifier.width(5.dp))
                    }
                    Text(
                        date?.text ?: project?.title ?: "Inbox",
                        style = style(11.5.sp, W.ink, bold = true),
                        maxLines = 1,
                    )
                }
            }
            Spacer(GlanceModifier.defaultWeight())
            // A task with unfinished steps can't be finished; the button is for the current step.
            val step = f.currentStep
            Box(
                GlanceModifier.size(46.dp)
                    .clickable(
                        if (step?.canFinish == false) openApp(context, taskId = step.task.id)
                        else actionRunCallback<CompleteTaskAction>(actionParametersOf(TaskIdKey to (step?.task ?: f.task).id)),
                    )
                    .semantics { contentDescription = "${if (step?.canFinish == false) "Open" else "Complete"} ${(step?.task ?: f.task).title}" },
                contentAlignment = Alignment.Center,
            ) {
                Image(
                    ImageProvider(R.drawable.ic_widget_cookie),
                    contentDescription = null,
                    modifier = GlanceModifier.size(46.dp),
                    colorFilter = ColorFilter.tint(W.focusActionBg),
                )
                Image(
                    ImageProvider(if (step?.canFinish == false) R.drawable.ic_widget_chevron else R.drawable.ic_widget_check),
                    contentDescription = null,
                    modifier = GlanceModifier.size(21.dp),
                    colorFilter = ColorFilter.tint(W.focusActionFg),
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Today: electric-lime card with an expressive wavy progress ring and Bricolage hero numeral.

class TodayWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Single

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val repo = loadedRepo(context)
        provideContent {
            val board = rememberWidgetBoard(repo)
            Themed { TodayContent(board) }
        }
    }
}

class TodayWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TodayWidget()
}

private data class RingCacheKey(val done: Int, val left: Int, val ink: Int, val px: Int)
private val lastRingBitmap = AtomicReference<Pair<RingCacheKey, Bitmap>?>(null)

@Composable
private fun TodayContent(board: Board) {
    val context = LocalContext.current
    val (done, left) = board.todayProgress()
    val total = done + left
    val description = if (left == 0) "All clear today, $done done" else "$done done, $left left today"
    val inkArgb = LocalWidgetColors.current.palette.light.ink.toArgb()
    val ring = remember(done, left, inkArgb) { cachedWavyRingBitmap(context, done, left, inkArgb) }

    Column(
        GlanceModifier.fillMaxSize()
            .appWidgetBackground()
            .background(W.lime)
            .cornerRadius(28.dp)
            .padding(12.dp)
            .clickable(openApp(context)),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("TODAY", style = style(11.5.sp, W.darkInk, bold = true))
            Spacer(GlanceModifier.defaultWeight())
            if (total > 0) {
                Text(
                    "$done/$total",
                    style = style(11.sp, W.navFg, bold = true),
                    modifier = GlanceModifier.background(W.darkInk).cornerRadius(10.dp).padding(horizontal = 7.dp, vertical = 2.dp),
                )
            }
        }
        Spacer(GlanceModifier.defaultWeight())
        Image(
            ImageProvider(ring),
            contentDescription = description,
            modifier = GlanceModifier.size(106.dp),
        )
        Spacer(GlanceModifier.defaultWeight())
    }
}

private val displayTypefaceCache = ConcurrentHashMap<Pair<Int, Int>, Typeface>()

/**
 * The bundled fonts are variable, so a weight has to be set on their `wght` axis; asking `Typeface.create` for a
 * weight only picks the default instance or fakes bold. That needs API 29; older phones get the nearest style.
 */
private fun loadDisplayTypeface(context: Context, fontRes: Int, weight: Int): Typeface =
    displayTypefaceCache.getOrPut(fontRes to weight) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            runCatching {
                val font = Font.Builder(context.resources, fontRes)
                    .setFontVariationSettings("'wght' $weight")
                    .setWeight(weight)
                    .build()
                return@getOrPut Typeface.CustomFallbackBuilder(FontFamily.Builder(font).build()).build()
            }
        }
        val base = runCatching { ResourcesCompat.getFont(context, fontRes) }.getOrNull() ?: Typeface.DEFAULT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            Typeface.create(base, weight, false)
        } else {
            Typeface.create(base, if (weight >= 600) Typeface.BOLD else Typeface.NORMAL)
        }
    }

private fun cachedWavyRingBitmap(context: Context, done: Int, left: Int, ink: Int): Bitmap {
    val px = (106 * context.resources.displayMetrics.density).toInt().coerceIn(140, 640)
    val key = RingCacheKey(done, left, ink, px)
    lastRingBitmap.get()?.takeIf { it.first == key && !it.second.isRecycled }?.let { return it.second }
    return wavyRingBitmap(context, done, left, ink, px).also { lastRingBitmap.set(key to it) }
}

/**
 * Renders an expressive Material 3 wavy circular progress ring into a bitmap at the screen's density, so it is as
 * sharp as the vector icons around it. Even at density 4 that is about 424px square (~720KB), well inside what
 * RemoteViews accepts; the bound only guards against odd density values.
 */
private fun wavyRingBitmap(context: Context, done: Int, left: Int, ink: Int, px: Int): Bitmap {
    val scale = px / 106f
    val bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)

    val cx = px / 2f
    val cy = px / 2f
    val baseR = 41f * scale
    val stroke = 9.5f * scale
    val amp = 2.6f * scale
    val waves = 12
    val trackColor = (ink and 0x00FFFFFF) or 0x45000000
    val medallionColor = 0x66FFFFFF

    val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = stroke
        strokeCap = Paint.Cap.ROUND
        color = trackColor
    }
    val wavePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = stroke
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        color = ink
    }

    val total = done + left
    // Only a day that had something in it and got it all done earns the closed ring; an empty day shows the bare track.
    val allClear = total > 0 && left == 0
    val fraction = when {
        allClear -> 1f
        total <= 0 -> 0f
        else -> (done.toFloat() / total).coerceIn(0f, 1f)
    }

    val rect = RectF(cx - baseR, cy - baseR, cx + baseR, cy + baseR)

    if (allClear) {
        // Celebratory full closed wavy ring with a soft luminous inner center.
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = medallionColor
        }
        canvas.drawCircle(cx, cy, baseR - stroke * 0.65f, fillPaint)
        val closed = Path()
        val steps = 180
        for (i in 0..steps) {
            val rad = -PI / 2.0 + 2.0 * PI * i / steps
            val r = baseR + amp * sin(waves * rad).toFloat()
            val x = cx + r * cos(rad).toFloat()
            val y = cy + r * sin(rad).toFloat()
            if (i == 0) closed.moveTo(x, y) else closed.lineTo(x, y)
        }
        closed.close()
        canvas.drawPath(closed, wavePaint)
    } else if (fraction <= 0.001f) {
        canvas.drawArc(rect, 0f, 360f, false, trackPaint)
    } else {
        val sweepDeg = 360f * fraction
        val gapDeg = 14f
        val trackSweep = (360f - sweepDeg - gapDeg * 2f).coerceAtLeast(0f)
        if (trackSweep > 4f) {
            canvas.drawArc(rect, -90f + sweepDeg + gapDeg, trackSweep, false, trackPaint)
        }

        // Expressive wavy progress arc with tapered ends so rounded caps align smoothly.
        val path = Path()
        val steps = (sweepDeg / 2f).toInt().coerceAtLeast(16)
        for (i in 0..steps) {
            val t = i.toFloat() / steps
            val deg = -90.0 + sweepDeg * t
            val rad = Math.toRadians(deg)
            val taper = sin(PI * t).toFloat().coerceIn(0f, 1f)
            val r = baseR + amp * taper * sin(waves * rad).toFloat()
            val x = cx + r * cos(rad).toFloat()
            val y = cy + r * sin(rad).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        canvas.drawPath(path, wavePaint)
    }

    val heroTypeface = loadDisplayTypeface(context, R.font.bricolage_grotesque, 800)
    val labelTypeface = loadDisplayTypeface(context, R.font.figtree, 700)

    val heroPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = ink
        textAlign = Paint.Align.CENTER
        typeface = heroTypeface
    }
    val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = ink
        textAlign = Paint.Align.CENTER
        typeface = labelTypeface
    }

    if (left == 0) {
        heroPaint.textSize = 16.5f * scale
        canvas.drawText("All", cx, cy - 2f * scale, heroPaint)
        canvas.drawText("clear", cx, cy + 16f * scale, heroPaint)
    } else {
        heroPaint.textSize = 29f * scale
        canvas.drawText("$left", cx, cy + 6f * scale, heroPaint)
        subPaint.textSize = 11.5f * scale
        canvas.drawText("left", cx, cy + 22f * scale, subPaint)
    }

    return bitmap
}
