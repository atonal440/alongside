package com.atonal440.alongside.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.material3.toShape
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atonal440.alongside.data.sync.SyncStatus
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.CalendarState
import com.atonal440.alongside.domain.CalendarView
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.CHIPS
import com.atonal440.alongside.domain.CurrentFilter
import com.atonal440.alongside.domain.QueryShow
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.label
import com.atonal440.alongside.domain.leftToday
import com.atonal440.alongside.domain.listed
import com.atonal440.alongside.domain.refinementCount
import com.atonal440.alongside.domain.READY
import com.atonal440.alongside.domain.TaskFacts
import com.atonal440.alongside.domain.friendlyDay
import com.atonal440.alongside.domain.greeting
import com.atonal440.alongside.domain.longDate
import com.atonal440.alongside.domain.summary
import com.atonal440.alongside.domain.weekdayLong
import com.atonal440.alongside.ui.components.AlongsideMark
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.ExpressiveBadge
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.FoldRow
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.SectionLabel
import com.atonal440.alongside.ui.components.TaskRow
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import java.time.temporal.ChronoUnit

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ListScreen(
    board: Board,
    calendar: CalendarView?,
    filter: CurrentFilter,
    name: String,
    sync: SyncStatus,
    onRefresh: () -> Unit,
    onSearch: (String) -> Unit,
    onOpenFilters: () -> Unit,
    onOpenTask: (String) -> Unit,
    onComplete: (String) -> Unit,
    onOpenSettings: () -> Unit,
    onOpenTags: () -> Unit,
    views: ViewActions,
    modifier: Modifier = Modifier,
) {
    val c = LocalColors.current
    val plain = filter.isPlainReady
    val found = remember(board, filter.query) { filter.query?.let(board::listed) }
    val visible = found?.tasks.orEmpty()
    val (focus, rest) = remember(visible, plain) { if (plain) visible.partition { it.isFocused } else emptyList<TaskFacts>() to emptyList() }
    val folds = remember(board, plain) {
        if (!plain) emptyList() else {
            val napping = board.listed(READY.copy(show = listOf(QueryShow.Deferred))).tasks
            val waiting = board.showCounts.getValue(QueryShow.Waiting)
            buildList {
                if (napping.isNotEmpty()) add(Triple(AppIcons.Moon, nappingLabel(napping), QueryShow.Deferred to napping.size))
                if (waiting > 0) add(Triple(AppIcons.Lock, "Waiting on something", QueryShow.Waiting to waiting))
            }
        }
    }
    // The board is rebuilt every minute, so events leave as they end.
    val events = remember(calendar, board) { calendar?.leftToday(board.now, board.zone).orEmpty() }
    val calendarStopped = calendar?.state == CalendarState.Reconnect
    val projectTitle = { id: String? -> board.ws.project(id)?.title }
    val pullState = rememberPullToRefreshState()

    PullToRefreshBox(
        isRefreshing = sync == SyncStatus.Syncing,
        onRefresh = onRefresh,
        state = pullState,
        modifier = modifier.fillMaxSize(),
        indicator = {
            PullToRefreshDefaults.LoadingIndicator(
                state = pullState,
                isRefreshing = sync == SyncStatus.Syncing,
                modifier = Modifier.align(Alignment.TopCenter),
                containerColor = c.lavender,
                color = c.ink,
            )
        },
    ) {
        LazyColumn(
            Modifier.fillMaxSize().navigationBarsPadding(),
            contentPadding = PaddingValues(bottom = 128.dp),
        ) {
            item(key = "header") { Header(board, name, sync, onOpenSettings, onOpenTags, onRefresh) }
            item(key = "search") { SearchBar(filter.query, board.counts.pending, onSearch, onOpenFilters) }
            item(key = "chips") { ViewChips(board, filter, views) }
            filter.saved?.let { saved -> item(key = "saved") { SavedFilterCard(board, saved, filter, found, views) } }

            if (plain) {
                if (events.isNotEmpty() || calendarStopped) {
                    item(key = "events_header") { SectionLabel("On your calendar", icon = AppIcons.Calendar, count = events.size.takeIf { it > 0 }) }
                    item(key = "events") { TodayEventsCard(events, calendarStopped) }
                }

                if (focus.isNotEmpty()) {
                    item(key = "focus_header") {
                        SectionLabel("Focus", icon = AppIcons.StarFilled, count = focus.size, accent = true)
                    }
                    itemsIndexed(focus, key = { _, it -> "focus:${it.task.id}" }) { index, facts ->
                        Column(Modifier.animateItem()) {
                            TaskRow(
                                facts = facts,
                                projectTitle = projectTitle(facts.task.project_id),
                                onOpen = onOpenTask,
                                onComplete = onComplete,
                                index = index,
                                count = focus.size,
                                emphasized = true,
                            )
                            if (index < focus.lastIndex) Spacer(Modifier.height(3.dp))
                        }
                    }
                }

                item(key = "ready_header") { SectionLabel("Ready now", count = rest.size) }
                if (rest.isEmpty()) {
                    item(key = "ready_empty") {
                        EmptyCard(if (focus.isEmpty()) "Nothing's ready. Enjoy the quiet." else "Just your focus for now.")
                    }
                }
                itemsIndexed(rest, key = { _, it -> it.task.id }) { index, facts ->
                    Column(Modifier.animateItem()) {
                        TaskRow(
                            facts = facts,
                            projectTitle = projectTitle(facts.task.project_id),
                            onOpen = onOpenTask,
                            onComplete = onComplete,
                            index = index,
                            count = rest.size,
                        )
                        if (index < rest.lastIndex) Spacer(Modifier.height(3.dp))
                    }
                }

                if (folds.isNotEmpty()) {
                    item(key = "folds_header") { SectionLabel("On the side") }
                    itemsIndexed(folds, key = { _, f -> "fold:${f.third.first}" }) { index, (icon, label, pair) ->
                        Column {
                            FoldRow(
                                icon = icon,
                                text = label,
                                count = pair.second,
                                onClick = { views.onQuickView(pair.first) },
                                index = index,
                                total = folds.size,
                            )
                            if (index < folds.lastIndex) Spacer(Modifier.height(3.dp))
                        }
                    }
                }
            } else if (found != null) {
                val sectionTitle = filter.query?.show?.sorted()?.joinToString(" · ") { if (it == QueryShow.Ready) "Ready now" else it.label } ?: "Unfinished"
                item(key = "filtered_header") { SectionLabel(sectionTitle, count = visible.size) }
                if (visible.isEmpty()) {
                    item(key = "filtered_empty") {
                        EmptyCard(if (found.needsEdit) "Nothing until the filter is changed." else "Nothing matches. Try loosening the filters.")
                    }
                }
                itemsIndexed(visible, key = { _, it -> it.task.id }) { index, facts ->
                    Column(Modifier.animateItem()) {
                        TaskRow(
                            facts = facts,
                            projectTitle = projectTitle(facts.task.project_id),
                            onOpen = onOpenTask,
                            onComplete = onComplete,
                            index = index,
                            count = visible.size,
                            emphasized = facts.isFocused,
                        )
                        if (index < visible.lastIndex) Spacer(Modifier.height(3.dp))
                    }
                }
            }
        }
    }
}

private fun nappingLabel(napping: List<TaskFacts>): String {
    val days = napping.mapNotNull { listOfNotNull(it.deferUntil.takeIf { _ -> it.isNapping }, it.opensAt).maxOrNull()?.atZone(Clock.zone)?.toLocalDate() }.distinct().sorted()
    val first = days.firstOrNull() ?: return "Napping"
    val day = when (ChronoUnit.DAYS.between(Clock.today(), first)) {
        0L -> "later today"
        1L -> "tomorrow"
        in 2..6 -> weekdayLong(first)
        else -> friendlyDay(first)
    }
    return if (days.size == 1) "Napping until $day" else "Napping, first back $day"
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun Header(
    board: Board,
    name: String,
    sync: SyncStatus,
    onOpenSettings: () -> Unit,
    onOpenTags: () -> Unit,
    onRefresh: () -> Unit,
) {
    val c = LocalColors.current
    var menu by remember { mutableStateOf(false) }
    val (doneToday, leftToday) = remember(board) { board.todayProgress() }
    val totalToday = doneToday + leftToday
    val progress by animateFloatAsState(
        targetValue = if (totalToday > 0) doneToday.toFloat() / totalToday else 0f,
        animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
        label = "todayProgress",
    )

    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp)) {
        Row(
            Modifier.padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AlongsideMark(Modifier.size(48.dp).semantics { contentDescription = "Alongside" })
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        longDate(Clock.today()).uppercase(),
                        style = Type.section,
                        color = c.muted,
                    )
                    if (sync == SyncStatus.Syncing) {
                        LoadingIndicator(
                            modifier = Modifier.size(16.dp),
                            color = c.focusAccent,
                        )
                    }
                }
                Spacer(Modifier.height(2.dp))
                Text(greeting(name), style = Type.display, color = c.ink)
            }
            Box {
                IconBtn(AppIcons.More, "More", onClick = { menu = true }, tonal = true)
                DropdownMenu(
                    expanded = menu,
                    onDismissRequest = { menu = false },
                    shape = RoundedCornerShape(20.dp),
                    containerColor = c.surface,
                ) {
                    DropdownMenuItem(
                        text = { Text("Sync now", style = Type.label) },
                        leadingIcon = { Icon(AppIcons.Sync, null, Modifier.size(18.dp)) },
                        onClick = { menu = false; onRefresh() },
                    )
                    DropdownMenuItem(
                        text = { Text("Tags", style = Type.label) },
                        leadingIcon = { Icon(AppIcons.Tag, null, Modifier.size(18.dp)) },
                        onClick = { menu = false; onOpenTags() },
                    )
                    DropdownMenuItem(
                        text = { Text("Settings", style = Type.label) },
                        leadingIcon = { Icon(AppIcons.Filters, null, Modifier.size(18.dp)) },
                        onClick = { menu = false; onOpenSettings() },
                    )
                }
            }
        }

        Spacer(Modifier.height(12.dp))

        // Dynamic status & today's rhythm strip.
        val isFailed = sync is SyncStatus.Failed
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(22.dp),
            color = if (isFailed) c.urgentBg else c.surface,
            border = if (!isFailed) BorderStroke(1.dp, c.divider) else null,
        ) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = if (sync is SyncStatus.Failed) sync.message else board.summary(),
                        style = Type.body.copy(fontSize = 14.sp, lineHeight = 19.sp),
                        color = if (isFailed) c.urgentFg else c.muted,
                        modifier = Modifier.weight(1f),
                    )
                    if (totalToday > 0 && !isFailed) {
                        Text(
                            "$doneToday/$totalToday today",
                            style = Type.tag,
                            color = if (doneToday == totalToday) c.onLimeContainer else c.ink,
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(if (doneToday == totalToday) c.limeContainer else c.soft)
                                .padding(horizontal = 10.dp, vertical = 4.dp),
                        )
                    }
                }
                AnimatedVisibility(
                    visible = totalToday > 0 && !isFailed,
                    enter = expandVertically() + fadeIn(),
                    exit = shrinkVertically() + fadeOut(),
                ) {
                    LinearWavyProgressIndicator(
                        progress = { progress },
                        modifier = Modifier
                            .padding(top = 10.dp)
                            .fillMaxWidth(),
                        color = if (doneToday == totalToday) c.lime else c.focusAccent,
                        trackColor = c.segOff,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun SearchBar(query: TaskQuery?, total: Int, onSearch: (String) -> Unit, onOpenFilters: () -> Unit) {
    val c = LocalColors.current
    var focused by remember { mutableStateOf(false) }
    val borderColor by animateColorAsState(
        targetValue = if (focused) c.focusAccent else Color.Transparent,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "searchBorder",
    )

    Surface(
        modifier = Modifier
            .padding(start = 16.dp, end = 16.dp, top = 12.dp)
            .fillMaxWidth()
            .height(54.dp),
        shape = CircleShape,
        color = c.soft,
        border = if (borderColor != Color.Transparent) BorderStroke(1.5.dp, borderColor) else null,
    ) {
        Row(
            Modifier.padding(start = 18.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(AppIcons.Search, null, Modifier.size(18.dp), tint = if (focused) c.focusAccent else c.muted)
            Box(Modifier.weight(1f)) {
                val text = query?.text.orEmpty()
                if (text.isEmpty()) Text("Search $total tasks", style = Type.body, color = c.muted)
                BasicTextField(
                    value = text,
                    enabled = query != null,
                    onValueChange = onSearch,
                    singleLine = true,
                    textStyle = Type.body.copy(color = c.ink),
                    cursorBrush = SolidColor(c.focusAccent),
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged { focused = it.isFocused }
                        .semantics { contentDescription = "Search tasks" },
                )
            }
            if (query?.text != null) {
                IconBtn(AppIcons.Close, "Clear search", onClick = { onSearch("") }, size = 18.dp)
            }
            val active = query?.refinementCount ?: 0
            // One that can't be read can't be changed either.
            if (query != null) Box {
                IconBtn(
                    icon = AppIcons.Filters,
                    label = if (active > 0) "Filters, $active active" else "Filters",
                    onClick = onOpenFilters,
                    size = 20.dp,
                    containerColor = if (active > 0) c.lavender else c.card,
                    tint = c.ink,
                )
                if (active > 0) {
                    Box(
                        Modifier
                            .align(Alignment.TopEnd)
                            .offset(2.dp, (-2).dp)
                            .size(20.dp)
                            .clip(MaterialShapes.SoftBurst.toShape())
                            .background(c.peach),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            "$active",
                            style = Type.tag.copy(fontSize = 10.sp),
                            color = c.onPeach,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }
        }
    }
}

/** The quick views, then the saved filters. */
@Composable
private fun ViewChips(board: Board, filter: CurrentFilter, views: ViewActions) {
    Row(
        Modifier
            .horizontalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        CHIPS.forEach { show ->
            FilterChip(
                text = show.label,
                selected = filter.saved == null && filter.query?.show == listOf(show),
                onClick = { views.onQuickView(show) },
                count = board.showCounts[show],
                height = 38.dp,
            )
        }
        board.ws.savedFilters.forEach { saved ->
            FilterChip(
                text = saved.title,
                selected = filter.saved?.id == saved.id,
                onClick = { views.onOpen(saved.id) },
                height = 38.dp,
                leading = { Icon(AppIcons.Filters, null, Modifier.size(14.dp)) },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun EmptyCard(text: String, modifier: Modifier = Modifier) {
    val c = LocalColors.current
    Surface(
        modifier = modifier.padding(horizontal = 16.dp, vertical = 4.dp).fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        color = c.surface,
    ) {
        Row(
            Modifier.padding(horizontal = 18.dp, vertical = 18.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ExpressiveBadge(MaterialShapes.Flower, c.limeContainer, size = 34.dp) {
                Icon(AppIcons.Sun, null, Modifier.size(17.dp), tint = c.onLimeContainer)
            }
            Text(text, style = Type.body, color = c.muted)
        }
    }
}

@Composable
fun EmptyNote(text: String) {
    EmptyCard(text)
}
