package com.atonal440.alongside

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import com.atonal440.alongside.data.SampleData
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.SyncStatus
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.ChosenFilter
import com.atonal440.alongside.domain.QueryShow
import com.atonal440.alongside.domain.QueryTags
import com.atonal440.alongside.domain.READY
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.on
import com.atonal440.alongside.domain.storedText
import com.atonal440.alongside.domain.taggedWith
import com.atonal440.alongside.ui.screens.FiltersSheet
import com.atonal440.alongside.ui.screens.ListScreen
import com.atonal440.alongside.ui.screens.SavedFilterSheet
import com.atonal440.alongside.ui.screens.ViewActions
import com.atonal440.alongside.ui.theme.AlongsideTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class FilterScreensTest {
    @get:Rule val rule = createComposeRule()
    private val workspace = SampleData.workspace()
    private val calls = mutableListOf<Any>()

    private fun showList(chosen: ChosenFilter, ws: Workspace = workspace) = rule.setContent {
        AlongsideTheme(darkTheme = false, expressive = true) {
            ListScreen(
                Board(ws), null, chosen.on(ws), "Alex", SyncStatus.Idle, onRefresh = {}, onSearch = {}, onOpenFilters = {}, onOpenTask = {}, onComplete = {},
                onOpenSettings = {}, onOpenTags = {},
                views = ViewActions(
                    onQuickView = { calls += it }, onOpen = { calls += "open $it" }, onSave = { calls += "save" }, onDiscard = { calls += "discard" },
                    onEdit = { calls += "edit $it" }, onChange = { calls += it },
                ),
            )
        }
    }

    private fun showSheet(query: TaskQuery) = rule.setContent {
        AlongsideTheme(darkTheme = false, expressive = true) {
            FiltersSheet(Board(workspace), query, onApply = { calls += it }, onSave = { title, it -> calls += title to it }, onDismiss = {})
        }
    }

    @Test fun `saved filters are beside the quick views`() {
        showList(ChosenFilter())
        rule.onNodeWithText("Out and about").performScrollTo().performClick()
        rule.onNodeWithText("Someday").performScrollTo().performClick()
        assertEquals(listOf("open f_errands", QueryShow.Someday), calls)
        rule.onAllNodesWithContentDescription("Edit filter Out and about").assertCountEquals(0)
    }

    @Test fun `an open filter says what it asks, and its changes are saved or discarded`() {
        showList(ChosenFilter("f_errands", taggedWith("g_errand").copy(maxEstimateMinutes = 20)))
        rule.onNodeWithText("@errand · up to 20m").assertExists()
        rule.onNodeWithText("Save changes").performClick()
        rule.onNodeWithText("Discard").performClick()
        rule.onNodeWithContentDescription("Edit filter Out and about").performClick()
        assertEquals(listOf("save", "discard", "edit f_errands"), calls)
    }

    @Test fun `a filter that names something deleted can be mended`() {
        val without = READY.copy(tags = QueryTags(none = listOf("g_gone1")))
        val ws = workspace.copy(filters = workspace.filters.map { it.copy(query_json = without.storedText()) })
        showList(ChosenFilter("f_errands"), ws)
        rule.onNodeWithText("so it finds nothing until that is removed", substring = true).assertExists()
        rule.onNodeWithText("Remove it from the filter").performClick()
        assertEquals(listOf<Any>(READY), calls)
    }

    @Test fun `a newer filter is shown by name and asks for an update`() {
        showList(ChosenFilter("f_errands"), workspace.copy(filters = workspace.filters.map { it.copy(query_json = """{"version":2}""") }))
        rule.onNodeWithText("Update the app to use it.", substring = true).assertExists()
        rule.onAllNodesWithContentDescription("Filters").assertCountEquals(0)
    }

    @Test fun `a filter that cannot be read can only be deleted`() {
        val newer = workspace.savedFilters[0].copy(query_json = """{"version":2}""")
        rule.setContent {
            AlongsideTheme(darkTheme = false, expressive = true) {
                SavedFilterSheet(newer, listOf(newer, workspace.savedFilters[1]), onRename = {}, onMove = {}, onDelete = {}, onDismiss = {})
            }
        }
        rule.onNodeWithText("Delete").assertExists()
        rule.onAllNodesWithText("Save").assertCountEquals(0)
        rule.onAllNodesWithContentDescription("Move later").assertCountEquals(0)
    }

    @Test fun `what is picked in the sheet is applied, and what it does not offer is kept`() {
        val query = READY.copy(tags = QueryTags(all = listOf("g_errand", "g_message")))
        showSheet(query)
        rule.onNodeWithText("Next 7 days").performScrollTo().performClick()
        rule.onNodeWithText("Ready now", substring = true).performScrollTo().performClick()
        rule.onNodeWithText("ALL OF THESE TAGS").performScrollTo().assertExists()
        rule.onNodeWithText("Nothing matches").performClick()
        assertEquals(listOf<Any>(query.copy(show = null, whens = listOf(com.atonal440.alongside.domain.QueryWhen.Week))), calls)
    }

    @Test fun `a narrowed list is saved under a name`() {
        showSheet(READY)
        rule.onAllNodesWithText("Save as…").assertCountEquals(0)
        rule.onNodeWithText("Urgent").performScrollTo().performClick()
        rule.onNodeWithText("Save as…").performClick()
        rule.onNodeWithText("Save").assertIsNotEnabled()
        rule.onNode(hasSetTextAction()).performTextInput("On fire")
        rule.onNodeWithText("Save").performClick()
        assertEquals(listOf<Any>("On fire" to READY.copy(priority = listOf(com.atonal440.alongside.data.Priority.URGENT))), calls)
    }

    @Test fun `a filter is renamed, moved and deleted, which is asked first`() {
        var all by mutableStateOf(workspace.savedFilters)
        rule.setContent {
            AlongsideTheme(darkTheme = false, expressive = true) {
                SavedFilterSheet(all.first { it.id == "f_errands" }, all, onRename = { calls += it }, onMove = { calls += it; all = all.reversed() }, onDelete = { calls += "delete" }, onDismiss = {})
            }
        }
        rule.onNodeWithText("Save").assertIsNotEnabled()
        rule.onAllNodesWithContentDescription("Move earlier").assertCountEquals(0)
        rule.onNodeWithContentDescription("Move later").performClick()
        rule.onNodeWithText("2 of 2 saved filters").assertExists()
        rule.onNode(hasSetTextAction()).performTextReplacement("Errands")
        rule.onNodeWithText("Save").performClick()
        rule.onNodeWithText("Delete").performClick()
        assertEquals(listOf<Any>(1, "Errands"), calls)
        rule.onAllNodesWithText("Delete")[1].performClick()
        assertEquals("delete", calls.last())
    }
}
