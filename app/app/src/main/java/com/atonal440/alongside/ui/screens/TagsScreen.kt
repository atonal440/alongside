package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.listed
import com.atonal440.alongside.domain.namedByLine
import com.atonal440.alongside.domain.tagOrder
import com.atonal440.alongside.domain.tagTitleProblem
import com.atonal440.alongside.domain.taggedWith
import com.atonal440.alongside.domain.typedTagTitle
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

private fun counted(count: Int, one: String) = "$count $one${if (count == 1) "" else "s"}"

/** Every tag, with what carries it. The place to rename and delete them. [onSave] gets no id for a new tag. */
@Composable
fun TagsScreen(board: Board, onShow: (String) -> Unit, onSave: (id: String?, title: String) -> Unit, onDelete: (String) -> Unit, onClose: () -> Unit) {
    val c = LocalColors.current
    val tags = remember(board) { board.ws.tags.sortedWith(tagOrder) }
    LazyColumn(
        Modifier.fillMaxSize().background(c.ground).statusBarsPadding().navigationBarsPadding().imePadding(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        item(key = "title") {
            Column {
                IconBtn(AppIcons.Back, "Back", onClose, tonal = true)
                Text("Tags", style = Type.display, color = c.ink, modifier = Modifier.padding(start = 4.dp, top = 10.dp))
                Text(
                    "What tasks are like, across projects. Type @name when you add a task to use one, or to make it.",
                    style = Type.body, color = c.muted, modifier = Modifier.padding(start = 4.dp, top = 6.dp, bottom = 8.dp),
                )
            }
        }
        item(key = "new") { TagCard { TagNameForm("New tag", "", "Add", tags, except = null, onSave = { onSave(null, it) }) } }
        if (tags.isEmpty()) item(key = "empty") { Text("No tags yet.", style = Type.body, color = c.muted, modifier = Modifier.padding(8.dp)) }
        items(tags, key = { it.id }) { tag ->
            TagCard { TagEntry(tag, tags, board, onShow = { onShow(tag.id) }, onRename = { onSave(tag.id, it) }, onDelete = { onDelete(tag.id) }) }
        }
    }
}

@Composable
private fun TagCard(content: @Composable () -> Unit) {
    Surface(shape = RoundedCornerShape(22.dp), color = LocalColors.current.card, modifier = Modifier.fillMaxWidth(), content = content)
}

private enum class Mode { Show, Rename, Delete }

@Composable
private fun TagEntry(tag: Tag, tags: List<Tag>, board: Board, onShow: () -> Unit, onRename: (String) -> Unit, onDelete: () -> Unit) {
    val c = LocalColors.current
    var mode by remember(tag.id) { mutableStateOf(Mode.Show) }
    val open = remember(board, tag.id) { board.listed(taggedWith(tag.id)).tasks.size }
    val routines = remember(board, tag.id) { board.ws.duties.count { tag.id in it.tagIds } }
    when (mode) {
        Mode.Rename -> TagNameForm(
            "New name for ${tag.title}", tag.title, "Save", tags, except = tag.id,
            onSave = { if (it != tag.title) onRename(it); mode = Mode.Show }, onCancel = { mode = Mode.Show },
        )
        Mode.Delete -> {
            // Finished tasks carry it too, so this counts more than the open ones.
            val tasks = remember(board, tag.id) { board.ws.tasks.count { tag.id in it.tagIds } }
            val uses = listOfNotNull(counted(tasks, "task").takeIf { tasks > 0 }, counted(routines, "routine").takeIf { routines > 0 })
            Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 14.dp, bottom = 4.dp)) {
                Text(
                    "Delete @${tag.title}? " + (if (uses.isEmpty()) "Nothing carries it." else "It comes off ${uses.joinToString(" and ")}, which stay.") +
                        board.ws.namedByLine(tag.id)?.let { " $it" }.orEmpty(),
                    style = Type.body, color = c.ink,
                )
                Row {
                    TextButton(onClick = { mode = Mode.Show; onDelete() }) { Text("Delete it", color = c.urgentFg) }
                    TextButton(onClick = { mode = Mode.Show }) { Text("Keep", color = c.focusAccent) }
                }
            }
        }
        Mode.Show -> Row(Modifier.padding(end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).clickable(onClickLabel = "Show its tasks", onClick = onShow).padding(start = 16.dp, top = 12.dp, bottom = 12.dp)) {
                Text("@${tag.title}", style = Type.rowTitle, color = c.ink)
                Text(
                    counted(open, "open task") + if (routines > 0) ", ${counted(routines, "routine")}" else "",
                    style = Type.meta, color = c.muted,
                )
            }
            IconBtn(AppIcons.Edit, "Rename ${tag.title}", { mode = Mode.Rename }, size = 18.dp)
            IconBtn(AppIcons.Trash, "Delete ${tag.title}", { mode = Mode.Delete }, size = 18.dp)
        }
    }
}

@Composable
private fun TagNameForm(label: String, title: String, action: String, tags: List<Tag>, except: String?, onSave: (String) -> Unit, onCancel: (() -> Unit)? = null) {
    val c = LocalColors.current
    var typed by remember { mutableStateOf(title) }
    val name = typedTagTitle(typed)
    val problem = if (name.isEmpty()) null else tagTitleProblem(name, tags, except)
    val canSave = name.isNotEmpty() && problem == null

    fun save() {
        if (!canSave) return
        onSave(name)
        typed = title
    }

    Column(Modifier.padding(12.dp)) {
        Field(typed, { typed = it }, label, Type.body, capitalization = KeyboardCapitalization.None, imeAction = ImeAction.Done, onImeAction = ::save)
        problem?.let { LimitNote(it) }
        if (typed.isNotBlank() || onCancel != null) {
            Row {
                TextButton(onClick = ::save, enabled = canSave) { Text(action, color = if (canSave) c.focusAccent else c.muted) }
                onCancel?.let { TextButton(onClick = it) { Text("Cancel", color = c.muted) } }
            }
        }
    }
}
