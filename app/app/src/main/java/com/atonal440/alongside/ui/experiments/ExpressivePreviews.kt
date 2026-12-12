package com.atonal440.alongside.ui.experiments

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.SampleData
import com.atonal440.alongside.data.ai.ModelAvailability
import com.atonal440.alongside.data.ai.ModelOutcome
import com.atonal440.alongside.data.sync.SyncStatus
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.Filters
import com.atonal440.alongside.domain.TapeDraft
import com.atonal440.alongside.domain.TapeLine
import com.atonal440.alongside.ui.ExpressiveBottomDock
import com.atonal440.alongside.ui.Tab
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.PebbleCheck
import com.atonal440.alongside.ui.components.PrimaryButton
import com.atonal440.alongside.ui.components.TonalButton
import com.atonal440.alongside.ui.screens.DetailScreen
import com.atonal440.alongside.ui.screens.EditTaskScreen
import com.atonal440.alongside.ui.screens.FiledReceipt
import com.atonal440.alongside.ui.screens.ListScreen
import com.atonal440.alongside.ui.screens.ProjectsScreen
import com.atonal440.alongside.ui.screens.QuickAddCanvas
import com.atonal440.alongside.ui.screens.RoutinesScreen
import com.atonal440.alongside.ui.screens.Segmented
import com.atonal440.alongside.ui.theme.AlongsideTheme
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import java.time.LocalTime

/*
 * Material 3 Expressive preview gallery for Alongside. Open in Android Studio Split/Design view
 * (or render via preview tools) to compare light and dark themes and try Interactive mode.
 */

private val sampleBoard by lazy { Board(SampleData.workspace()) }

@Composable
private fun TasksShellPreviewContent() {
    val c = LocalColors.current
    Box(Modifier.fillMaxSize().background(c.ground)) {
        ListScreen(
            board = sampleBoard,
            filters = Filters(),
            name = "Alex",
            sync = SyncStatus.Idle,
            onRefresh = {},
            onQuickView = {},
            onSearch = {},
            onOpenFilters = {},
            onOpenTask = {},
            onComplete = {},
            onOpenSettings = {},
        )
        ExpressiveBottomDock(
            tab = Tab.Tasks,
            onSelect = {},
            onNewTask = {},
            modifier = Modifier.align(Alignment.BottomCenter).padding(horizontal = 16.dp, vertical = 14.dp),
        )
    }
}

@Preview(name = "Tasks · Light", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveTasksLight() {
    AlongsideTheme(darkTheme = false) { TasksShellPreviewContent() }
}

@Preview(name = "Tasks · Dark", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveTasksDark() {
    AlongsideTheme(darkTheme = true) { TasksShellPreviewContent() }
}

@Preview(name = "Detail · Light", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveDetailLight() {
    AlongsideTheme(darkTheme = false) {
        DetailScreen(
            board = sampleBoard,
            taskId = "t_tax",
            onBack = {},
            onOpenTask = {},
            onComplete = {},
            onToggleFocus = {},
            onNap = {},
            onWake = {},
            onSomeday = {},
            onDelete = {},
        )
    }
}

@Preview(name = "Detail · Dark", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveDetailDark() {
    AlongsideTheme(darkTheme = true) {
        DetailScreen(
            board = sampleBoard,
            taskId = "t_tax",
            onBack = {},
            onOpenTask = {},
            onComplete = {},
            onToggleFocus = {},
            onNap = {},
            onWake = {},
            onSomeday = {},
            onDelete = {},
        )
    }
}

@Preview(name = "Edit Task · Light", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveEditTaskLight() {
    AlongsideTheme(darkTheme = false) {
        EditTaskScreen(
            board = sampleBoard,
            task = sampleBoard.ws.task("t_tax")!!,
            onSave = { _, _ -> },
            onDismiss = {},
        )
    }
}

@Preview(name = "Projects · Light", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveProjectsLight() {
    AlongsideTheme(darkTheme = false) {
        val c = LocalColors.current
        Box(Modifier.fillMaxSize().background(c.ground)) {
            ProjectsScreen(board = sampleBoard, onOpenProject = {})
            ExpressiveBottomDock(
                tab = Tab.Projects,
                onSelect = {},
                onNewTask = {},
                modifier = Modifier.align(Alignment.BottomCenter).padding(horizontal = 16.dp, vertical = 14.dp),
            )
        }
    }
}

@Preview(name = "Routines · Light", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveRoutinesLight() {
    AlongsideTheme(darkTheme = false) {
        val c = LocalColors.current
        Box(Modifier.fillMaxSize().background(c.ground)) {
            RoutinesScreen(board = sampleBoard, onOpenTask = {}, onOpenSeries = {})
            ExpressiveBottomDock(
                tab = Tab.Routines,
                onSelect = {},
                onNewTask = {},
                modifier = Modifier.align(Alignment.BottomCenter).padding(horizontal = 16.dp, vertical = 14.dp),
            )
        }
    }
}

@Preview(name = "Interactive controls", widthDp = 392, showBackground = true)
@Composable
fun ExpressiveControlsPreview() {
    AlongsideTheme(darkTheme = false) {
    val c = LocalColors.current
    var done by remember { mutableStateOf(false) }
    var order by remember { mutableStateOf(0) }
    Column(
        Modifier.fillMaxWidth().background(c.ground).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            PebbleCheck("Try morphing check", done = done, onComplete = { done = !done })
            Text(if (done) "Morphed into lime cookie!" else "Tap pebble to morph", style = Type.rowTitle, color = c.ink)
        }
        Segmented(listOf("Soonest", "Newest", "A to Z"), order) { order = it }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PrimaryButton("Mark done", icon = AppIcons.Check, onClick = {}, modifier = Modifier.weight(1f))
            TonalButton("Nap", icon = AppIcons.Moon, onClick = {})
        }
        Spacer(Modifier.height(4.dp))
    }
    }
}

private val previewQuickAddDraft by lazy {
    TapeDraft(
        title = "Mail the Q3 estimated tax payment",
        projectId = sampleBoard.ws.projects.firstOrNull { it.title == "Taxes" }?.id,
        date = Clock.today().plusDays(2),
        time = LocalTime.of(17, 0),
        kickoff = "Vouchers are in the blue folder. Pay from savings, not checking.",
        printed = listOf(TapeLine.What, TapeLine.When, TapeLine.Kickoff),
    )
}

@Preview(name = "QuickAdd · What Light", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveQuickAddWhatLight() {
    val draft = TapeDraft(
        title = "Mail the Q3 estimated tax payment",
        projectId = sampleBoard.ws.projects.firstOrNull { it.title == "Taxes" }?.id,
        printed = listOf(TapeLine.What),
    )
    AlongsideTheme(darkTheme = false) {
        QuickAddCanvas(
            board = sampleBoard,
            initialProject = null,
            availability = ModelAvailability.Available to null,
            downloadLine = null,
            onInterpret = { ModelOutcome(null, "", 0, 0) },
            onDownload = {},
            onCreate = { _, cb -> cb("t_preview") },
            onUndoCreate = {},
            onDismiss = {},
            initialDraft = draft,
            initialExpanded = TapeLine.What,
            autoFocus = false,
        )
    }
}

@Preview(name = "QuickAdd · Connected Stack Light", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveQuickAddStackLight() {
    AlongsideTheme(darkTheme = false) {
        QuickAddCanvas(
            board = sampleBoard,
            initialProject = null,
            availability = ModelAvailability.Available to null,
            downloadLine = null,
            onInterpret = { ModelOutcome(null, "", 0, 0) },
            onDownload = {},
            onCreate = { _, cb -> cb("t_preview") },
            onUndoCreate = {},
            onDismiss = {},
            initialDraft = previewQuickAddDraft,
            initialExpanded = TapeLine.When,
            autoFocus = false,
        )
    }
}

@Preview(name = "QuickAdd · Connected Stack Dark", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveQuickAddStackDark() {
    AlongsideTheme(darkTheme = true) {
        QuickAddCanvas(
            board = sampleBoard,
            initialProject = null,
            availability = ModelAvailability.Available to null,
            downloadLine = null,
            onInterpret = { ModelOutcome(null, "", 0, 0) },
            onDownload = {},
            onCreate = { _, cb -> cb("t_preview") },
            onUndoCreate = {},
            onDismiss = {},
            initialDraft = previewQuickAddDraft,
            initialExpanded = TapeLine.When,
            autoFocus = false,
        )
    }
}

@Preview(name = "QuickAdd · Filed Light", widthDp = 392, heightDp = 852, showBackground = true)
@Composable
fun ExpressiveQuickAddFiledLight() {
    AlongsideTheme(darkTheme = false) {
        QuickAddCanvas(
            board = sampleBoard,
            initialProject = null,
            availability = ModelAvailability.Available to null,
            downloadLine = null,
            onInterpret = { ModelOutcome(null, "", 0, 0) },
            onDownload = {},
            onCreate = { _, cb -> cb("t_preview") },
            onUndoCreate = {},
            onDismiss = {},
            initialDraft = TapeDraft(),
            initialFiled = FiledReceipt(previewQuickAddDraft, "t_preview", "Filed under Taxes"),
            autoFocus = false,
        )
    }
}
