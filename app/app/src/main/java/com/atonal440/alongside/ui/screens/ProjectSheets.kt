package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.ProjectNode
import com.atonal440.alongside.domain.flatten
import com.atonal440.alongside.domain.parentChoices
import com.atonal440.alongside.domain.pathTitle
import com.atonal440.alongside.domain.projectTreeOf
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.ProjectDot
import com.atonal440.alongside.ui.components.TonalButton
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

/** Projects as an indented list to pick one from; [noneLabel] is the choice of none. */
@Composable
private fun ProjectChoices(nodes: List<ProjectNode>, noneLabel: String, selectedId: String?, onSelect: (String?) -> Unit) {
    val c = LocalColors.current
    @Composable
    fun choice(id: String?, title: String, depth: Int) {
        val selected = id == selectedId
        Surface(
            color = if (selected) c.lavender else c.surface,
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton) { onSelect(id) },
        ) {
            Row(
                Modifier.heightIn(min = 48.dp).padding(start = 14.dp + 20.dp * depth, end = 14.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (id != null) ProjectDot(id, 12.dp) else Icon(AppIcons.Tasks, null, Modifier.size(14.dp), tint = c.muted)
                Text(title, style = Type.label, color = c.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                if (selected) Icon(AppIcons.Check, null, Modifier.size(16.dp), tint = c.ink)
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        choice(null, noneLabel, 0)
        nodes.forEach { (project, depth) -> choice(project.id, project.title, depth) }
    }
}

/** A task's project: its path, and a sheet to pick another or start a new one. */
@Composable
fun ProjectField(ws: Workspace, selectedId: String?, onSelect: (String?) -> Unit, onCreateProject: (String) -> String) {
    val c = LocalColors.current
    var picking by remember { mutableStateOf(false) }
    val title = when {
        selectedId == null -> "Inbox"
        ws.project(selectedId) == null -> "Unknown project"
        ws.isHidden(selectedId) -> "${ws.pathTitle(selectedId)} (Archived)"
        else -> ws.pathTitle(selectedId)
    }
    Surface(
        onClick = { picking = true },
        shape = RoundedCornerShape(18.dp),
        color = c.soft,
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Project: $title" },
    ) {
        Row(
            Modifier.padding(horizontal = 16.dp, vertical = 13.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (selectedId != null) ProjectDot(selectedId, 12.dp)
            Text(title, style = Type.body, color = c.ink, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Icon(AppIcons.ChevronRight, null, Modifier.size(16.dp), tint = c.muted)
        }
    }
    if (picking) {
        ProjectPickerSheet(ws, selectedId, onPick = { onSelect(it); picking = false }, onCreateProject = onCreateProject, onDismiss = { picking = false })
    }
}

@Composable
private fun ProjectPickerSheet(ws: Workspace, selectedId: String?, onPick: (String?) -> Unit, onCreateProject: (String) -> String, onDismiss: () -> Unit) {
    val c = LocalColors.current
    val nodes = remember(ws) { projectTreeOf(ws.openProjects).flatten() }
    var naming by remember { mutableStateOf(false) }
    AlongsideSheet(onDismiss) {
        Column(Modifier.navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 20.dp)) {
            Text("Project", style = Type.sheetTitle, color = c.ink, modifier = Modifier.padding(start = 4.dp, bottom = 12.dp))
            ProjectChoices(nodes, "Inbox", selectedId, onPick)
            Spacer(Modifier.size(12.dp))
            if (naming) {
                NameField("New project's name", "Create") { onPick(onCreateProject(it)) }
            } else {
                TonalButton("New project", onClick = { naming = true }, icon = AppIcons.Plus)
            }
        }
    }
}

/** A name and the button that takes it, for things that need nothing else. Emptied once taken. */
@Composable
internal fun NameField(placeholder: String, action: String, onDone: (String) -> Unit) {
    var name by remember { mutableStateOf("") }
    val valid = name.isNotBlank() && name.length <= TaskLimits.TITLE_MAX
    // A lambda, and it reads the name itself: a reference to a local function compares equal whatever it captured, so
    // the field would keep the first one, from when the name was still empty.
    val take = {
        if (name.isNotBlank() && name.length <= TaskLimits.TITLE_MAX) {
            onDone(name)
            name = ""
        }
    }
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) { Field(name, { name = it }, placeholder, Type.body, imeAction = ImeAction.Done, onImeAction = take) }
            Spacer(Modifier.width(8.dp))
            TonalButton(action, onClick = take, enabled = valid)
        }
        if (name.length > TaskLimits.TITLE_MAX) LimitNote("Names can be ${TaskLimits.TITLE_MAX} characters at most.")
    }
}

/** Creates a project, or renames and moves [project]. */
@Composable
fun ProjectSheet(ws: Workspace, project: Project?, parentId: String?, onSave: (title: String, parentId: String?) -> Unit, onDismiss: () -> Unit) {
    val c = LocalColors.current
    var title by remember { mutableStateOf(project?.title.orEmpty()) }
    var inside by remember { mutableStateOf(if (project != null) project.parent_id else parentId) }
    val choices = remember(ws, project?.id) { ws.parentChoices(project?.id) }
    AlongsideSheet(onDismiss) {
        Column(Modifier.navigationBarsPadding().imePadding().padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 20.dp)) {
            Text(if (project == null) "New project" else "Edit project", style = Type.sheetTitle, color = c.ink, modifier = Modifier.padding(bottom = 14.dp))
            Field(title, { title = it }, "Name", Type.body)
            if (title.length > TaskLimits.TITLE_MAX) LimitNote("Names can be ${TaskLimits.TITLE_MAX} characters at most.")
            Spacer(Modifier.size(18.dp))
            SheetLabel("Inside")
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                // Where it is now stays on offer even when nothing new could go there, as under an archived project.
                val kept = inside?.let(ws::project)?.takeIf { p -> choices.none { it.project.id == p.id } }
                ProjectChoices(listOfNotNull(kept?.let { ProjectNode(it, 0, emptyList()) }) + choices, "Nothing (top level)", inside) { inside = it }
            }
            // A sync can delete or archive the chosen one while the sheet is up.
            val placeable = inside == null || choices.any { it.project.id == inside } || (project != null && inside == project.parent_id && ws.project(inside) != null)
            if (!placeable) LimitNote("The project chosen above was archived or deleted. Choose another.")
            Spacer(Modifier.size(16.dp))
            PrimaryButton(
                if (project == null) "Create" else "Save",
                onClick = { onSave(title, inside) },
                enabled = placeable && title.isNotBlank() && title.length <= TaskLimits.TITLE_MAX,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

/** Asks before archiving or deleting. A null [confirm] only explains why it can't be done. */
@Composable
internal fun ConfirmDialog(title: String, text: String, confirm: String?, danger: Boolean, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val c = LocalColors.current
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.surface,
        titleContentColor = c.ink,
        textContentColor = c.muted,
        shape = RoundedCornerShape(28.dp),
        title = { Text(title, style = Type.sheetTitle) },
        text = { Text(text, style = Type.body) },
        confirmButton = {
            if (confirm != null) TextButton(onClick = { onConfirm(); onDismiss() }) { Text(confirm, color = if (danger) c.urgentFg else c.focusAccent) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(if (confirm == null) "Close" else "Cancel", color = c.ink) } },
    )
}
