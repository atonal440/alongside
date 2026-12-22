package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialShapes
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.domain.namedByLine
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.MAX_PROJECT_DEPTH
import com.atonal440.alongside.domain.ProjectFacts
import com.atonal440.alongside.domain.ProjectNode
import com.atonal440.alongside.domain.ProjectView
import com.atonal440.alongside.domain.TaskFacts
import com.atonal440.alongside.domain.archiveEffects
import com.atonal440.alongside.domain.deleteBlocker
import com.atonal440.alongside.domain.deleteEffects
import com.atonal440.alongside.domain.flatten
import com.atonal440.alongside.domain.moreText
import com.atonal440.alongside.domain.openText
import com.atonal440.alongside.domain.projectColor
import com.atonal440.alongside.domain.projectFacts
import com.atonal440.alongside.domain.projectSiblings
import com.atonal440.alongside.domain.projectTreeOf
import com.atonal440.alongside.domain.projectView
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.ExpressiveBadge
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.FoldRow
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.components.ProjectDot
import com.atonal440.alongside.ui.components.SectionLabel
import com.atonal440.alongside.ui.components.TaskRow
import com.atonal440.alongside.ui.components.TonalButton
import com.atonal440.alongside.ui.components.projectPolygon
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

/** "5 open · 1 overdue · 2 undated · Next: Fri". */
@Composable
private fun FactsLine(facts: ProjectFacts, board: Board, modifier: Modifier = Modifier) {
    val c = LocalColors.current
    val more = facts.moreText(board.today)
    Text(
        buildAnnotatedString {
            append(facts.openText())
            if (facts.overdue > 0) { append(" · "); withStyle(SpanStyle(color = c.urgentFg)) { append("${facts.overdue} overdue") } }
            if (more.isNotEmpty()) append(" · $more")
        },
        style = Type.meta, color = c.muted, modifier = modifier,
    )
}

/** Every open project as a tree: a card for each at the top, with those under it nested inside. */
@Composable
fun ProjectsScreen(
    board: Board,
    onOpenProject: (String) -> Unit,
    onOpenInbox: () -> Unit,
    onReopenProject: (String) -> Unit,
    onNewProject: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = LocalColors.current
    val tree = remember(board) { projectTreeOf(board.ws.openProjects) }
    val facts = remember(board) { board.projectFacts(board.ws.openProjects) }
    val inbox = remember(board) { board.facts.filter { !it.isDone && board.ws.project(it.task.project_id) == null } }
    val archived = remember(board) { board.ws.archivedProjects.sortedBy { it.title.lowercase() } }

    LazyColumn(
        modifier.fillMaxSize().navigationBarsPadding(),
        contentPadding = PaddingValues(bottom = 128.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "title") {
            Column {
                ScreenTitle(title = "Projects", subtitle = "Everything you have going, and what is under it.", badge = "${facts.size} open")
                TonalButton("New project", onNewProject, Modifier.padding(horizontal = 16.dp), icon = AppIcons.Plus)
            }
        }
        items(tree, key = { it.project.id }) { node -> ProjectCard(node, facts, board, onOpenProject) }
        item(key = "inbox") { InboxCard(ready = inbox.count { it.isReady }, open = inbox.size, onClick = onOpenInbox) }
        if (archived.isNotEmpty()) {
            item(key = "archived") {
                Column {
                    SectionLabel("Archived", count = archived.size)
                    archived.forEachIndexed { index, p ->
                        ArchivedRow(p, index, archived.size, onOpen = { onOpenProject(p.id) }, onReopen = { onReopenProject(p.id) })
                        if (index < archived.lastIndex) Spacer(Modifier.height(3.dp))
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ProjectCard(root: ProjectNode, facts: Map<String, ProjectFacts>, board: Board, onOpen: (String) -> Unit) {
    val c = LocalColors.current
    val accent = Color(projectColor(root.project.id))
    Surface(shape = RoundedCornerShape(26.dp), color = c.card, modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
        Column {
            Row(
                Modifier.clickable { onOpen(root.project.id) }.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                ExpressiveBadge(projectPolygon(root.project.id), accent.copy(alpha = if (c.isDark) 0.28f else 0.18f), size = 44.dp) {
                    Box(Modifier.size(16.dp).clip(projectPolygon(root.project.id).toShape()).background(accent))
                }
                Column(Modifier.weight(1f)) {
                    Text(root.project.title, style = Type.rowTitle, color = c.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    facts[root.project.id]?.let { FactsLine(it, board) }
                }
                Icon(AppIcons.ChevronRight, null, Modifier.size(16.dp), tint = c.muted)
            }
            val nested = remember(root) { root.children.flatten() }
            if (nested.isNotEmpty()) {
                HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = c.divider)
                Column(Modifier.padding(vertical = 6.dp)) {
                    nested.forEach { (project, depth) ->
                        Row(
                            Modifier.clickable { onOpen(project.id) }.fillMaxWidth().heightIn(min = 48.dp)
                                .padding(start = 32.dp + 20.dp * (depth - 1), end = 16.dp, top = 6.dp, bottom = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            ProjectDot(project.id, 12.dp)
                            Column(Modifier.weight(1f)) {
                                Text(project.title, style = Type.label, color = c.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                facts[project.id]?.let { FactsLine(it, board) }
                            }
                            Icon(AppIcons.ChevronRight, null, Modifier.size(16.dp), tint = c.muted)
                        }
                    }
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

private enum class ProjectQuestion { Archive, Delete }

/** What the project page can ask for. */
class ProjectActions(
    val onBack: () -> Unit,
    val onOpenProject: (String) -> Unit,
    val onEdit: () -> Unit,
    val onAddSubproject: () -> Unit,
    val onMove: (by: Int) -> Unit,
    val onArchive: () -> Unit,
    val onReopen: (String) -> Unit,
    val onDelete: () -> Unit,
    val onOpenTask: (String) -> Unit,
    val onComplete: (String) -> Unit,
    val onOpenSeries: (String) -> Unit,
)

/** One project: where it sits, what is in it, and its unfinished tasks grouped by subproject. */
@Composable
fun ProjectScreen(board: Board, projectId: String, actions: ProjectActions) {
    val c = LocalColors.current
    val view = remember(board, projectId) { board.projectView(projectId) }
    var showDone by remember(projectId) { mutableStateOf(false) }
    var question by remember(projectId) { mutableStateOf<ProjectQuestion?>(null) }

    Column(Modifier.fillMaxSize().background(c.ground).pointerInput(Unit) {}.statusBarsPadding()) { // Taps on empty parts must not reach the list underneath.
        Row(
            Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            IconBtn(AppIcons.Back, "Back", actions.onBack, tonal = true)
            if (view != null) ProjectMenu(view, board, actions) { question = it }
        }
        if (view == null) {
            EmptyNote("This project isn't here any more.")
            return@Column
        }
        LazyColumn(Modifier.fillMaxSize().navigationBarsPadding(), contentPadding = PaddingValues(bottom = 112.dp)) {
            item(key = "heading") { ProjectHeading(view, board, actions) }
            if (view.sections.isEmpty()) item(key = "empty") { EmptyCard("Nothing open here.", Modifier.padding(top = 12.dp)) }
            view.sections.forEach { section ->
                item(key = "section:${section.project.id}") {
                    // The project's own tasks need no name above them until something else follows.
                    if (section.path != null) {
                        SectionLabel(section.path, Modifier.clickable { actions.onOpenProject(section.project.id) }, count = section.tasks.size)
                    } else {
                        SectionLabel("In ${view.project.title}", count = section.tasks.size)
                    }
                }
                taskRows(section.tasks, "", actions)
            }
            if (view.done.isNotEmpty()) {
                item(key = "done") {
                    Column(Modifier.padding(top = 18.dp, bottom = 8.dp)) {
                        FoldRow(AppIcons.Check, if (showDone) "Hide finished" else "Finished", view.done.size, onClick = { showDone = !showDone })
                    }
                }
                if (showDone) taskRows(view.done, "done:", actions)
            }
        }
    }

    if (view == null) return
    val project = view.project
    when (question) {
        ProjectQuestion.Archive -> ConfirmDialog(
            "Archive ${project.title}?", board.ws.archiveEffects(project.id), "Archive", danger = false, onConfirm = actions.onArchive, onDismiss = { question = null },
        )
        ProjectQuestion.Delete -> {
            val blocker = board.ws.deleteBlocker(project.id)
            ConfirmDialog(
                if (blocker == null) "Delete ${project.title}?" else "${project.title} can't be deleted yet", blocker ?: listOfNotNull(board.ws.deleteEffects(project.id), board.ws.namedByLine(project.id)).joinToString(" "),
                "Delete".takeIf { blocker == null }, danger = true, onConfirm = actions.onDelete, onDismiss = { question = null },
            )
        }
        null -> Unit
    }
}

private fun LazyListScope.taskRows(tasks: List<TaskFacts>, prefix: String, actions: ProjectActions) {
    itemsIndexed(tasks, key = { _, it -> "$prefix${it.task.id}" }) { index, facts ->
        Column(Modifier.animateItem()) {
            TaskRow(
                facts = facts,
                projectTitle = null,
                showProject = false,
                onOpen = { actions.onOpenTask(facts.task.id) },
                onComplete = { actions.onComplete(facts.task.id) },
                index = index,
                count = tasks.size,
                emphasized = facts.isFocused,
            )
            if (index < tasks.lastIndex) Spacer(Modifier.height(3.dp))
        }
    }
}

@Composable
private fun ProjectMenu(view: ProjectView, board: Board, actions: ProjectActions, onAsk: (ProjectQuestion) -> Unit) {
    val c = LocalColors.current
    var open by remember { mutableStateOf(false) }
    val siblings = remember(board, view.project.id) { board.ws.projectSiblings(view.project) }
    val place = siblings.indexOfFirst { it.id == view.project.id }

    @Composable
    fun entry(text: String, icon: ImageVector, color: Color = c.ink, onClick: () -> Unit) = DropdownMenuItem(
        text = { Text(text, style = Type.label, color = color) },
        leadingIcon = { Icon(icon, null, Modifier.size(18.dp), tint = color) },
        onClick = { open = false; onClick() },
    )
    Box {
        IconBtn(AppIcons.More, "Project options", onClick = { open = true }, tonal = true)
        DropdownMenu(open, onDismissRequest = { open = false }, shape = RoundedCornerShape(20.dp), containerColor = c.surface) {
            entry("Rename or move", AppIcons.Edit, onClick = actions.onEdit)
            if (view.hiddenBy == null && view.above.size + 1 < MAX_PROJECT_DEPTH) entry("Add subproject", AppIcons.Plus, onClick = actions.onAddSubproject)
            if (view.hiddenBy == null && place > 0) entry("Move up", AppIcons.ArrowUp) { actions.onMove(-1) }
            if (view.hiddenBy == null && place < siblings.lastIndex) entry("Move down", AppIcons.ArrowDown) { actions.onMove(1) }
            if (view.project.isActive) entry("Archive", AppIcons.Folder) { onAsk(ProjectQuestion.Archive) } else entry("Reopen", AppIcons.Reopen) { actions.onReopen(view.project.id) }
            entry("Delete", AppIcons.Trash, c.urgentFg) { onAsk(ProjectQuestion.Delete) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProjectHeading(view: ProjectView, board: Board, actions: ProjectActions) {
    val c = LocalColors.current
    Column(Modifier.padding(horizontal = 20.dp).padding(top = 6.dp)) {
        if (view.above.isNotEmpty()) {
            FlowRow(verticalArrangement = Arrangement.Center) {
                view.above.forEach { p ->
                    Text(
                        "${p.title} /", style = Type.label, color = c.muted,
                        modifier = Modifier.clip(CircleShape).clickable { actions.onOpenProject(p.id) }.padding(end = 6.dp, top = 8.dp, bottom = 8.dp),
                    )
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            ProjectDot(view.project.id, 20.dp)
            Text(view.project.title, style = Type.title, color = c.ink, modifier = Modifier.weight(1f))
        }
        view.facts[view.project.id]?.let { FactsLine(it, board, Modifier.padding(top = 6.dp)) }
        view.hiddenBy?.let { by ->
            Row(
                Modifier.padding(top = 12.dp).fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(c.soft).padding(start = 16.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(if (by.id == view.project.id) "Archived" else "Archived with ${by.title}", style = Type.label, color = c.muted, modifier = Modifier.weight(1f))
                TextButton(onClick = { actions.onReopen(by.id) }) { Text("Reopen ${by.title}", style = Type.tag, color = c.ink) }
            }
        }
        if (view.children.isNotEmpty() || view.series.isNotEmpty()) {
            FlowRow(
                Modifier.padding(top = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                view.children.forEach { p ->
                    FilterChip(
                        p.title, selected = false, onClick = { actions.onOpenProject(p.id) }, count = view.facts[p.id]?.open, height = 38.dp,
                        leading = { ProjectDot(p.id, 10.dp) },
                    )
                }
                view.series.forEach { d ->
                    FilterChip(
                        d.title, selected = false, onClick = { actions.onOpenSeries(d.id) }, height = 38.dp,
                        leading = { Icon(AppIcons.Repeat, "Routine", Modifier.size(15.dp), tint = c.ink) },
                    )
                }
            }
        }
    }
}
