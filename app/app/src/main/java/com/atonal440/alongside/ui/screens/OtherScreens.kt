package com.atonal440.alongside.ui.screens

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.Settings
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.INBOX
import com.atonal440.alongside.domain.STOPPED_LABEL
import com.atonal440.alongside.domain.TaskFacts
import com.atonal440.alongside.domain.friendlyDay
import com.atonal440.alongside.domain.liveSeries
import com.atonal440.alongside.domain.nextOccurrenceLabel
import com.atonal440.alongside.domain.projectColor
import com.atonal440.alongside.domain.recurrenceLabel
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.ui.components.AlongsideMark
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.ExpressiveBadge
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.OutlineButton
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.ProjectMeta
import com.atonal440.alongside.ui.components.Tag
import com.atonal440.alongside.ui.components.projectPolygon
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import java.text.DateFormat
import java.util.Date

@Composable
private fun ScreenTitle(title: String, subtitle: String, badge: String? = null) {
    val c = LocalColors.current
    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 22.dp, bottom = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(title, style = Type.display, color = c.ink)
            if (badge != null) {
                Tag(badge, c.lavender, c.ink)
            }
        }
        Text(subtitle, style = Type.body, color = c.muted, modifier = Modifier.padding(top = 6.dp))
    }
}

/** Projects with their live counts in an expressive 2-column bento grid; tapping one narrows the task list to it. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ProjectsScreen(board: Board, onOpenProject: (String) -> Unit, onReopenProject: (String) -> Unit, modifier: Modifier = Modifier) {
    val c = LocalColors.current
    val active = remember(board) { board.ws.openProjects.sortedBy { it.title.lowercase() } }
    val pending = remember(board) { board.facts.filterNot { it.isDone } }
    val rows = remember(active) { active.chunked(2) }
    val inbox = remember(board, pending) {
        pending.filter { it.task.project_id == null || board.ws.project(it.task.project_id) == null }
    }
    val archived = remember(board) { board.ws.archivedProjects.sortedBy { it.title.lowercase() } }

    LazyColumn(
        modifier.fillMaxSize().navigationBarsPadding(),
        contentPadding = PaddingValues(bottom = 128.dp),
    ) {
        item(key = "title") {
            ScreenTitle(
                title = "Projects",
                subtitle = "Tap any project to jump straight into its tasks.",
                badge = "${active.size} active",
            )
        }
        itemsIndexed(rows, key = { _, pair -> pair.joinToString(":") { it.id } }) { _, pair ->
            Row(
                Modifier.padding(horizontal = 16.dp, vertical = 5.dp).fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                pair.forEach { p ->
                    // Tapping it lists its subprojects' tasks too, so they count.
                    val mine = remember(board, p.id) { board.ws.projectTree(p.id).let { tree -> pending.filter { it.task.project_id in tree } } }
                    ProjectGridCard(
                        id = p.id,
                        title = p.title,
                        ready = mine.count { it.isReady },
                        open = mine.size,
                        onClick = { onOpenProject(p.id) },
                        modifier = Modifier.weight(1f),
                    )
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
        item(key = "inbox") {
            Spacer(Modifier.height(6.dp))
            InboxCard(
                ready = inbox.count { it.isReady },
                open = inbox.size,
                onClick = { onOpenProject(INBOX) },
            )
        }
        if (archived.isNotEmpty()) {
            item(key = "archived") {
                Text(
                    "Archived",
                    style = Type.section,
                    color = c.muted,
                    modifier = Modifier.padding(start = 22.dp, end = 22.dp, top = 22.dp, bottom = 8.dp),
                )
            }
            itemsIndexed(archived, key = { _, it -> "archived:" + it.id }) { index, p ->
                Column {
                    ArchivedRow(p, index, archived.size, onOpen = { onOpenProject(p.id) }, onReopen = { onReopenProject(p.id) })
                    if (index < archived.lastIndex) Spacer(Modifier.height(3.dp))
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ArchivedRow(project: Project, index: Int, total: Int, onOpen: () -> Unit, onReopen: () -> Unit) {
    val c = LocalColors.current
    SegmentedListItem(
        onClick = onOpen,
        shapes = ListItemDefaults.segmentedShapes(index = index, count = total),
        modifier = Modifier.padding(horizontal = 16.dp),
        colors = ListItemDefaults.segmentedColors(containerColor = c.soft, contentColor = c.ink),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        trailingContent = { TextButton(onClick = onReopen) { Text("Reopen", style = Type.tag, color = c.ink) } },
    ) {
        Text(project.title, style = Type.rowTitle, color = c.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ProjectGridCard(
    id: String,
    title: String,
    ready: Int,
    open: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = LocalColors.current
    val accent = Color(projectColor(id))
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val corner by animateDpAsState(
        targetValue = if (pressed) 16.dp else 26.dp,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "projectCardCorner",
    )

    Surface(
        onClick = onClick,
        modifier = modifier.heightIn(min = 146.dp),
        shape = RoundedCornerShape(corner),
        color = c.card,
        interactionSource = interaction,
    ) {
        Column(
            Modifier.padding(16.dp),
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Top,
            ) {
                ExpressiveBadge(
                    polygon = projectPolygon(id),
                    containerColor = accent.copy(alpha = if (c.isDark) 0.28f else 0.18f),
                    size = 44.dp,
                ) {
                    Box(
                        Modifier
                            .size(16.dp)
                            .clip(projectPolygon(id).toShape())
                            .background(accent),
                    )
                }
                Box(
                    Modifier.size(30.dp).clip(CircleShape).background(c.soft),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(AppIcons.ChevronRight, null, Modifier.size(16.dp), tint = c.muted)
                }
            }
            Spacer(Modifier.height(14.dp))
            Column {
                Row(
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text("$ready", style = Type.heroNumeral, color = c.ink)
                    Text(
                        "ready",
                        style = Type.meta,
                        color = c.muted,
                        modifier = Modifier.padding(bottom = 5.dp),
                    )
                }
                Spacer(Modifier.height(2.dp))
                Text(
                    title,
                    style = Type.rowTitle,
                    color = c.ink,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text("$open open", style = Type.meta, color = c.muted)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun InboxCard(ready: Int, open: Int, onClick: () -> Unit) {
    val c = LocalColors.current
    SegmentedListItem(
        onClick = onClick,
        shapes = ListItemDefaults.segmentedShapes(index = 0, count = 1),
        modifier = Modifier.padding(horizontal = 16.dp),
        colors = ListItemDefaults.segmentedColors(
            containerColor = c.soft,
            contentColor = c.ink,
        ),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        leadingContent = {
            ExpressiveBadge(MaterialShapes.Clover4Leaf, c.lavender, size = 42.dp) {
                Icon(AppIcons.Tasks, null, Modifier.size(18.dp), tint = c.ink)
            }
        },
        trailingContent = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "$ready ready",
                    style = Type.tag,
                    color = c.ink,
                    modifier = Modifier.clip(CircleShape).background(c.card).padding(horizontal = 10.dp, vertical = 4.dp),
                )
                Icon(AppIcons.ChevronRight, null, Modifier.size(18.dp), tint = c.muted)
            }
        },
    ) {
        Column {
            Text("Inbox", style = Type.rowTitle, color = c.ink)
            Text("$open open without a project", style = Type.meta, color = c.muted)
        }
    }
}

/**
 * Repeating work. A series (duty) is listed once, whether or not it has made a task yet: the worker makes each occurrence
 * only when it is due, so the list is the only place an upcoming one shows. Older repeating tasks that are not in a series follow.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun RoutinesScreen(board: Board, onOpenTask: (String) -> Unit, onOpenSeries: (String) -> Unit, modifier: Modifier = Modifier) {
    val series = remember(board) { liveSeries(board.ws.duties) }
    val legacy = remember(board) {
        board.facts.filter { it.isRepeating && it.task.duty_id == null && !it.isDone }
            .sortedWith(compareBy(nullsLast()) { it.soonest })
    }
    val totalCount = series.size + legacy.size

    LazyColumn(
        modifier.fillMaxSize().navigationBarsPadding(),
        contentPadding = PaddingValues(bottom = 128.dp),
    ) {
        item(key = "title") {
            ScreenTitle(
                title = "Routines",
                subtitle = "Things that come back around.",
                badge = if (totalCount > 0) "$totalCount" else null,
            )
        }
        if (totalCount == 0) {
            item(key = "empty") { EmptyCard("No repeating tasks yet.") }
        }
        itemsIndexed(series, key = { _, it -> "series:" + it.id }) { index, d ->
            Column {
                SeriesRow(
                    duty = d,
                    stopped = board.ws.isStopped(d),
                    projectTitle = board.ws.project(d.project_id)?.title,
                    index = index,
                    total = totalCount,
                    onClick = { onOpenSeries(d.id) },
                )
                if (index < totalCount - 1) Spacer(Modifier.height(3.dp))
            }
        }
        itemsIndexed(legacy, key = { _, it -> it.task.id }) { index, f ->
            val overallIndex = series.size + index
            Column {
                RoutineRow(
                    f = f,
                    projectTitle = board.ws.project(f.task.project_id)?.title,
                    index = overallIndex,
                    total = totalCount,
                    onClick = { onOpenTask(f.task.id) },
                )
                if (overallIndex < totalCount - 1) Spacer(Modifier.height(3.dp))
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun SeriesRow(duty: Duty, stopped: Boolean, projectTitle: String?, index: Int, total: Int, onClick: () -> Unit) {
    val c = LocalColors.current
    SegmentedListItem(
        onClick = onClick,
        shapes = ListItemDefaults.segmentedShapes(index = index, count = total),
        modifier = Modifier.padding(horizontal = 16.dp),
        colors = ListItemDefaults.segmentedColors(
            containerColor = if (duty.isPaused || stopped) c.soft else c.card,
            contentColor = c.ink,
        ),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        leadingContent = {
            ExpressiveBadge(
                polygon = MaterialShapes.Cookie6Sided,
                containerColor = if (duty.isPaused || stopped) c.surfaceHigh else c.lavender,
                size = 40.dp,
            ) {
                Icon(AppIcons.Repeat, null, Modifier.size(18.dp), tint = c.ink)
            }
        },
        trailingContent = {
            Icon(AppIcons.ChevronRight, null, Modifier.size(18.dp), tint = c.muted)
        },
    ) {
        Column {
            Text(duty.title, style = Type.rowTitle, color = if (duty.isPaused || stopped) c.muted else c.ink)
            Spacer(Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Tag(recurrenceLabel(duty.rrule) ?: "Repeats", c.soft, c.ink)
                if (duty.isPaused) {
                    Tag("Paused", c.urgentBg, c.urgentFg)
                } else if (stopped) {
                    Tag(STOPPED_LABEL, c.soft, c.muted)
                } else {
                    nextOccurrenceLabel(duty)?.let { Text("Next $it", style = Type.meta, color = c.muted) }
                }
                ProjectMeta(duty.project_id, projectTitle)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun RoutineRow(f: TaskFacts, projectTitle: String?, index: Int, total: Int, onClick: () -> Unit) {
    val c = LocalColors.current
    SegmentedListItem(
        onClick = onClick,
        shapes = ListItemDefaults.segmentedShapes(index = index, count = total),
        modifier = Modifier.padding(horizontal = 16.dp),
        colors = ListItemDefaults.segmentedColors(
            containerColor = c.card,
            contentColor = c.ink,
        ),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        leadingContent = {
            ExpressiveBadge(MaterialShapes.Cookie6Sided, c.lavender, size = 40.dp) {
                Icon(AppIcons.Repeat, null, Modifier.size(18.dp), tint = c.ink)
            }
        },
        trailingContent = {
            Icon(AppIcons.ChevronRight, null, Modifier.size(18.dp), tint = c.muted)
        },
    ) {
        Column {
            Text(f.task.title, style = Type.rowTitle, color = c.ink)
            Spacer(Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Tag(recurrenceLabel(f.task) ?: "Repeats", c.soft, c.ink)
                f.soonest?.let {
                    Text(
                        "Next ${friendlyDay(it.atZone(Clock.zone).toLocalDate(), withDayNumber = true)}",
                        style = Type.meta,
                        color = c.muted,
                    )
                }
                ProjectMeta(f.task.project_id, projectTitle)
            }
        }
    }
}

/** Connection settings. Also the first screen on a fresh install. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SettingsScreen(
    current: Settings,
    syncedAtMillis: Long?,
    firstRun: Boolean,
    onSave: (Settings) -> Unit,
    onClose: () -> Unit,
    needsAttention: List<RetainedOp> = emptyList(),
    onRetryNeedsAttention: () -> Unit = {},
    onDiscardNeedsAttention: () -> Unit = {},
    theme: ThemePrefs? = null,
    onTheme: (ThemePrefs) -> Unit = {},
) {
    val c = LocalColors.current
    var url by remember { mutableStateOf(current.serverUrl.ifBlank { "http://10.0.2.2:8787" }) }
    var token by remember { mutableStateOf(current.token) }
    var name by remember { mutableStateOf(current.name) }
    val normalizedUrl = remember(url) { Settings.normalizeServerUrl(url) }

    Column(Modifier.fillMaxSize().background(c.ground).statusBarsPadding().navigationBarsPadding().imePadding()) {
        if (!firstRun) {
            IconBtn(AppIcons.Back, "Back", onClose, Modifier.padding(start = 12.dp, top = 12.dp), tonal = true)
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)) {
            if (firstRun) {
                Spacer(Modifier.height(36.dp))
                Box(contentAlignment = Alignment.Center) {
                    Box(
                        Modifier
                            .size(96.dp)
                            .clip(MaterialShapes.SoftBurst.toShape())
                            .background(c.peachContainer),
                    )
                    AlongsideMark(Modifier.size(68.dp))
                }
                Spacer(Modifier.height(22.dp))
                Text("Hello. Let's find your tasks.", style = Type.title, color = c.ink)
                Text(
                    "Point Alongside at your worker and paste its access token. Everything stays on this phone and your server.",
                    style = Type.body,
                    color = c.muted,
                    modifier = Modifier.padding(top = 10.dp),
                )
            } else {
                Text("Settings", style = Type.title, color = c.ink, modifier = Modifier.padding(top = 8.dp))
                val status = when {
                    current.sampleMode -> "Showing sample data. Nothing is sent anywhere."
                    syncedAtMillis != null -> "Last synced ${DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(syncedAtMillis))}."
                    else -> "Not synced yet."
                }
                Text(status, style = Type.body, color = c.muted, modifier = Modifier.padding(top = 8.dp))
                if (needsAttention.isNotEmpty()) NeedsAttentionCard(needsAttention, onRetryNeedsAttention, onDiscardNeedsAttention)
            }
            if (!firstRun && theme != null) {
                Spacer(Modifier.height(20.dp))
                AppearanceSection(theme, onTheme)
            }
            Spacer(Modifier.height(24.dp))
            SettingField("Server", url, { url = it }, "https://alongside.example.workers.dev", KeyboardType.Uri)
            if (url.isNotBlank() && normalizedUrl == null) {
                Text(
                    "That doesn't look like a web address. Try https://your-worker.workers.dev",
                    style = Type.meta,
                    color = c.urgentFg,
                    modifier = Modifier.padding(bottom = 16.dp),
                )
            }
            SettingField("Access token", token, { token = it }, "Your AUTH_TOKEN", KeyboardType.Password, secret = true)
            SettingField("What should I call you?", name, { name = it }, "Optional", KeyboardType.Text)
            Text(
                "On the emulator, 10.0.2.2 reaches a worker running on your computer.",
                style = Type.meta,
                color = c.muted,
                modifier = Modifier.padding(top = 4.dp, bottom = 16.dp),
            )
        }
        Column(
            Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            PrimaryButton(
                text = "Connect and sync",
                icon = AppIcons.Sync,
                enabled = normalizedUrl != null && token.isNotBlank(),
                onClick = { normalizedUrl?.let { onSave(Settings(it, token, name, sampleMode = false)) } },
                modifier = Modifier.fillMaxWidth(),
            )
            if (!current.sampleMode) {
                OutlineButton(
                    "Look around with sample data",
                    onClick = { onSave(Settings(normalizedUrl ?: "", token, name, sampleMode = true)) },
                    modifier = Modifier.fillMaxWidth(),
                )
            } else if (!firstRun) {
                OutlineButton(
                    "Keep using sample data",
                    onClick = { onSave(current.copy(name = name)) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

/** Changes the server refused, kept so the person's intent isn't lost: try them again as new changes, or discard. */
@Composable
private fun NeedsAttentionCard(ops: List<RetainedOp>, onRetry: () -> Unit, onDiscard: () -> Unit) {
    val c = LocalColors.current
    val count = ops.size
    Column(
        Modifier
            .padding(top = 16.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(24.dp))
            .background(c.urgentBg)
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            if (count == 1) "1 change needs attention" else "$count changes need attention",
            style = Type.rowTitle,
            color = c.urgentFg,
        )
        ops.take(3).forEach { r ->
            Text("${r.op.intent.describe()}: ${r.reason.message}", style = Type.body, color = c.urgentFg)
        }
        if (count > 3) Text("and ${count - 3} more", style = Type.meta, color = c.urgentFg)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PrimaryButton("Try again", onClick = onRetry, modifier = Modifier.weight(1f))
            OutlineButton("Discard", onClick = onDiscard, destructive = true)
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun SettingField(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    placeholder: String,
    type: KeyboardType,
    secret: Boolean = false,
) {
    val c = LocalColors.current
    var focused by remember { mutableStateOf(false) }
    val borderColor by animateColorAsState(
        targetValue = if (focused) c.focusAccent else Color.Transparent,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "settingFieldBorder",
    )

    Text(label.uppercase(), style = Type.section, color = c.muted, modifier = Modifier.padding(bottom = 8.dp))
    Surface(
        modifier = Modifier.padding(bottom = 18.dp).fillMaxWidth().heightIn(min = 54.dp),
        shape = RoundedCornerShape(18.dp),
        color = c.card,
        border = if (borderColor != Color.Transparent) BorderStroke(1.5.dp, borderColor) else BorderStroke(1.dp, c.divider),
    ) {
        Row(
            Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.weight(1f)) {
                if (value.isEmpty()) Text(placeholder, style = Type.body, color = c.muted)
                BasicTextField(
                    value = value,
                    onValueChange = onChange,
                    singleLine = true,
                    textStyle = Type.body.copy(color = c.ink),
                    cursorBrush = SolidColor(c.focusAccent),
                    keyboardOptions = KeyboardOptions(keyboardType = type, autoCorrectEnabled = false),
                    visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged { focused = it.isFocused }
                        .semantics { contentDescription = label },
                )
            }
        }
    }
}
