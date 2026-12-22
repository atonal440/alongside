package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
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
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.SavedFilter
import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.CurrentFilter
import com.atonal440.alongside.domain.QueryKind
import com.atonal440.alongside.domain.QueryResult
import com.atonal440.alongside.domain.QueryShow
import com.atonal440.alongside.domain.QuerySort
import com.atonal440.alongside.domain.QueryWhen
import com.atonal440.alongside.domain.READY
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.describe
import com.atonal440.alongside.domain.flatten
import com.atonal440.alongside.domain.formatEstimate
import com.atonal440.alongside.domain.isWorthSaving
import com.atonal440.alongside.domain.label
import com.atonal440.alongside.domain.listed
import com.atonal440.alongside.domain.pathTitle
import com.atonal440.alongside.domain.placesFor
import com.atonal440.alongside.domain.projectToggled
import com.atonal440.alongside.domain.showing
import com.atonal440.alongside.domain.projectTreeOf
import com.atonal440.alongside.domain.tagOrder
import com.atonal440.alongside.domain.tidied
import com.atonal440.alongside.domain.isReadable
import com.atonal440.alongside.domain.toggled
import com.atonal440.alongside.domain.usualSort
import com.atonal440.alongside.domain.withTags
import com.atonal440.alongside.domain.withoutMissing
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.ProjectDot
import com.atonal440.alongside.ui.components.TonalButton
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

/** What the task list can ask for about its quick views and saved filters. */
class ViewActions(
    val onQuickView: (QueryShow) -> Unit,
    /** Opens a saved filter, or closes the open one. */
    val onOpen: (String) -> Unit,
    /** Stores the changes made to the open filter. */
    val onSave: () -> Unit,
    val onDiscard: () -> Unit,
    val onEdit: (String) -> Unit,
    val onChange: (TaskQuery) -> Unit,
)

/** The saved filter that is open: what it asks, what is wrong with it, and what can be done to it. */
@Composable
fun SavedFilterCard(board: Board, saved: SavedFilter, current: CurrentFilter, found: QueryResult?, actions: ViewActions) {
    val c = LocalColors.current
    val query = current.query?.tidied()
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = c.surface,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).fillMaxWidth(),
    ) {
        Column(Modifier.padding(start = 18.dp, end = 8.dp, top = 8.dp, bottom = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(saved.title, style = Type.sheetTitle, color = c.ink, modifier = Modifier.weight(1f))
                IconBtn(AppIcons.Edit, "Edit filter ${saved.title}", { actions.onEdit(saved.id) }, size = 18.dp)
            }
            val asks = remember(query, board) { query?.describe(board.ws)?.joinToString(" · ")?.ifEmpty { "Every unfinished task" } }
            (asks ?: current.problem?.text)?.let { Text(it, style = Type.meta, color = c.muted, modifier = Modifier.padding(end = 10.dp)) }
            if (query != null && found != null && found.missingProjects.size + found.missingTags.size > 0) {
                Text(
                    if (found.needsEdit) "It leaves out a project or tag that was deleted, so it finds nothing until that is removed." else "It names a project or tag that was deleted.",
                    style = Type.body, color = c.ink, modifier = Modifier.padding(end = 10.dp, top = 8.dp),
                )
                TextButton(onClick = { actions.onChange(query.withoutMissing(board.ws)) }) { Text("Remove it from the filter", color = c.focusAccent) }
            }
            if (current.changed) {
                // The words line up with those above.
                Row(Modifier.offset(x = (-12).dp)) {
                    TextButton(onClick = actions.onSave) { Text("Save changes", color = c.focusAccent) }
                    TextButton(onClick = actions.onDiscard) { Text("Discard", color = c.muted) }
                }
            }
        }
    }
}

/** Renames, moves or deletes a saved filter. */
@Composable
fun SavedFilterSheet(filter: SavedFilter, all: List<SavedFilter>, onRename: (String) -> Unit, onMove: (Int) -> Unit, onDelete: () -> Unit, onDismiss: () -> Unit) {
    val c = LocalColors.current
    // What the name was when the sheet opened: a sync can change it meanwhile.
    val opened = remember(filter.id) { filter.title }
    var title by remember(filter.id) { mutableStateOf(opened) }
    var deleting by remember { mutableStateOf(false) }
    val at = all.indexOfFirst { it.id == filter.id }
    val (up, down) = remember(all, filter.id) { listOf(-1, 1).map { all.placesFor(filter.id, it) != null } }
    AlongsideSheet(onDismiss) {
        Column(
            Modifier.navigationBarsPadding().imePadding().padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text("Edit filter", style = Type.sheetTitle, color = c.ink)
            if (!filter.isReadable) {
                Text("This version of the app can't read ${filter.title}, so it can only delete it.", style = Type.body, color = c.muted)
                TonalButton("Delete", onClick = { deleting = true }, icon = AppIcons.Trash)
                return@Column
            }
            Column {
                Field(title, { title = it }, "Name", Type.body)
                if (title.length > TaskLimits.TITLE_MAX) LimitNote("Names can be ${TaskLimits.TITLE_MAX} characters at most.")
            }
            if (all.size > 1) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("${at + 1} of ${all.size} saved filters", style = Type.body, color = c.muted, modifier = Modifier.weight(1f))
                    if (up) IconBtn(AppIcons.ArrowUp, "Move earlier", { onMove(-1) })
                    if (down) IconBtn(AppIcons.ArrowDown, "Move later", { onMove(1) })
                }
                if ((!up && at > 0) || (!down && at < all.lastIndex)) LimitNote("A filter this version of the app can't read is in the way of moving it.")
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TonalButton("Delete", onClick = { deleting = true }, icon = AppIcons.Trash)
                PrimaryButton(
                    "Save",
                    onClick = { onRename(title); onDismiss() },
                    enabled = title.isNotBlank() && title.trim() != opened && title.length <= TaskLimits.TITLE_MAX,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
    if (deleting) {
        ConfirmDialog(
            "Delete “${filter.title}”?", "The tasks it finds stay. This can't be undone.", "Delete", danger = true,
            onConfirm = { onDelete(); onDismiss() }, onDismiss = { deleting = false },
        )
    }
}

/** "Narrow it down": everything a filter can ask, applied when the person taps "Show N tasks", or saved under a name. */
@Composable
fun FiltersSheet(board: Board, current: TaskQuery, onApply: (TaskQuery) -> Unit, onSave: (title: String, query: TaskQuery) -> Unit, onDismiss: () -> Unit) {
    val c = LocalColors.current
    var draft by remember { mutableStateOf(current) }
    var naming by remember { mutableStateOf(false) }
    // How the projects are meant outlasts taking the last one out, so that another can go in its place.
    var meaning by remember { mutableStateOf(current.projects) }
    val matching = remember(draft, board) { board.listed(draft).tasks.size }

    @Composable
    fun choice(label: String, selected: Boolean, count: Int? = null, leading: @Composable (() -> Unit)? = null, onClick: () -> Unit) =
        FilterChip(label, selected = selected, count = count, leading = leading, height = 40.dp, sheetStyle = true, onClick = onClick)

    AlongsideSheet(onDismiss) {
        Column(Modifier.navigationBarsPadding().imePadding()) {
            Row(
                Modifier.padding(start = 20.dp, end = 12.dp, top = 8.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Narrow it down", style = Type.sheetTitle, color = c.ink, modifier = Modifier.weight(1f))
                Surface(
                    onClick = { draft = READY.copy(text = draft.text, group = draft.group); meaning = null },
                    shape = CircleShape,
                    color = c.soft,
                ) {
                    Text("Clear all", style = Type.label, color = c.ink, modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp))
                }
            }
            Column(
                Modifier
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState())
                    .padding(start = 20.dp, end = 20.dp, top = 8.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                Choices(if (draft.show == null) "Show me (all unfinished)" else "Show me") {
                    QueryShow.entries.forEach { show ->
                        val label = when (show) {
                            QueryShow.Ready -> "Ready now"
                            QueryShow.Waiting -> "Waiting on something"
                            else -> show.label
                        }
                        choice(label, show in draft.show.orEmpty(), board.showCounts[show]) { draft = draft.showing(draft.show.toggled(show)) }
                    }
                }
                Choices("When") {
                    QueryWhen.entries.forEach { choice(it.label, it in draft.whens.orEmpty()) { draft = draft.copy(whens = draft.whens.toggled(it)) } }
                }
                Choices(if ((draft.projects ?: meaning)?.exclude == true) "Not in these projects" else "Project") {
                    val chosen = draft.projects?.ids.orEmpty()
                    // An archived project is only here while it is picked, so that it can be let go.
                    val archived = board.ws.projects.filter { it.id in current.projects?.ids.orEmpty() && board.ws.isHidden(it.id) }
                    (projectTreeOf(board.ws.openProjects).flatten().map { it.project } + archived).forEach { p ->
                        choice(
                            if (p in archived) "${board.ws.pathTitle(p.id)} (Archived)" else board.ws.pathTitle(p.id),
                            p.id in chosen, leading = { ProjectDot(p.id, 10.dp) },
                        ) { draft = draft.projectToggled(p.id, meaning) }
                    }
                    choice("Inbox", null in chosen) { draft = draft.projectToggled(null, meaning) }
                }
                Choices("Kind") {
                    QueryKind.entries.forEach { k ->
                        choice(
                            k.label, k in draft.kinds.orEmpty(),
                            leading = if (k == QueryKind.Routine) ({ Icon(AppIcons.Repeat, null, Modifier.size(16.dp), tint = c.ink) }) else null,
                        ) { draft = draft.copy(kinds = draft.kinds.toggled(k)) }
                    }
                }
                Choices("Priority") {
                    Priority.entries.reversed().forEach { choice(it.label, it in draft.priority.orEmpty()) { draft = draft.copy(priority = draft.priority.toggled(it)) } }
                }
                Choices("Takes at most") {
                    // One set in the web app or through Claude can be any number.
                    (COMMON_ESTIMATES + listOfNotNull(current.maxEstimateMinutes)).distinct().sorted().forEach { minutes ->
                        val on = draft.maxEstimateMinutes == minutes
                        choice(formatEstimate(minutes), on) { draft = draft.copy(maxEstimateMinutes = if (on) null else minutes) }
                    }
                }
                val tags = board.ws.tags.sortedWith(tagOrder)
                if (tags.isNotEmpty()) {
                    Choices("Any of these tags") {
                        tags.forEach { choice("@${it.title}", it.id in draft.tags?.any.orEmpty()) { draft = draft.withTags { copy(any = any.toggled(it.id)) } } }
                    }
                }
                // Made in the web app or through Claude. Here they can only be taken out.
                val all = tags.filter { it.id in current.tags?.all.orEmpty() }
                if (all.isNotEmpty()) {
                    Choices("All of these tags") {
                        all.forEach { choice("@${it.title}", it.id in draft.tags?.all.orEmpty()) { draft = draft.withTags { copy(all = this.all.toggled(it.id)) } } }
                    }
                }
                val none = tags.filter { it.id in current.tags?.none.orEmpty() }
                if (none.isNotEmpty()) {
                    Choices("None of these tags") {
                        none.forEach { choice("@${it.title}", it.id in draft.tags?.none.orEmpty()) { draft = draft.withTags { copy(none = this.none.toggled(it.id)) } } }
                    }
                }
                Choices("Order by") {
                    QuerySort.entries.forEach { by ->
                        choice(by.label, by == (draft.sort ?: draft.usualSort)) { draft = draft.copy(sort = by).let { if (it.usualSort == QuerySort.Date && by == QuerySort.Date) it.copy(sort = null) else it } }
                    }
                }
                Spacer(Modifier.height(4.dp))
            }
            Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (naming) {
                    NameField("Name this filter", "Save") { onSave(it, draft) }
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (draft.isWorthSaving) TonalButton("Save as…", onClick = { naming = true })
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
    }
}

@Composable
private fun Choices(label: String, chips: @Composable () -> Unit) {
    Column {
        SheetLabel(label)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { chips() }
    }
}
