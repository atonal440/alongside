package com.atonal440.alongside

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.atonal440.alongside.data.DeferKind
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyCatchUp
import com.atonal440.alongside.data.LinkType
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLink
import com.atonal440.alongside.data.TaskType
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.EditPart
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.QueuedOp
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.data.sync.RetainedReason
import com.atonal440.alongside.domain.refusals
import com.atonal440.alongside.ui.screens.ReviewActions
import com.atonal440.alongside.ui.screens.ReviewScreen
import com.atonal440.alongside.ui.theme.AlongsideTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class ReviewTest {
    @get:Rule val rule = createComposeRule()

    private val conflict = RetainedReason.Conflict(409, "Changed.", 5)
    private val refused = RetainedReason.Rejected(422, "Title is not allowed.")
    private fun behind(id: String) = RetainedReason.Dependency(id, "Not sent because what it depends on was rejected.")
    private val ws = Workspace(
        tasks = listOf(Task("t_fern", "Water the ferns", notes = "Theirs", tag_ids = "[\"g_home\"]", priority = Priority.HIGH)),
        duties = listOf(Duty("d_bins", "Bins", rrule = "FREQ=WEEKLY", dtstart = "2026-10-01T12:00:00Z")),
        tags = listOf(Tag("g_home", "home"), Tag("g_phone", "phone")),
    )
    private fun ops(vararg changes: Pair<Intent, RetainedReason>) = changes.mapIndexed { i, (intent, reason) ->
        RetainedOp(i + 1L, QueuedOp(i + 1L, "c_$i", intent, null, "2026-10-02T09:00:0$i.000Z"), reason)
    }
    private fun only(intent: Intent, reason: RetainedReason = conflict) = refusals(ops(intent to reason), ws).single()

    // ---- What the review says ----

    @Test fun `each part of an edit is set against what is there now`() {
        val edit = only(Intent.SetContent("t_fern", title = "Water the ferns", setNotes = true, notes = "Mine", setKickoffNote = true, kickoffNote = "Fill the can"))
        assertEquals("Water the ferns", edit.subject)
        assertEquals(
            listOf(listOf("Title", "Water the ferns", "Water the ferns", false), listOf("Notes", "Theirs", "Mine", true), listOf("Kickoff note", "None", "Fill the can", true)),
            edit.fields.map { listOf(it.label, it.now, it.yours, it.differs) },
        )
        assertEquals(setOf(EditPart.NOTES, EditPart.KICKOFF), edit.choices)
    }

    @Test fun `one difference is not a choice`() =
        assertEquals(emptySet<EditPart>(), only(Intent.SetContent("t_fern", title = "Water the ferns", setNotes = true, notes = "Mine")).choices)

    @Test fun `what is already so, or gone, can only be dismissed`() {
        val same = only(Intent.SetPriority("t_fern", Priority.HIGH))
        assertTrue(same.alreadyDone)
        assertFalse(same.canRetry)
        val gone = only(Intent.SetPriority("t_none", Priority.HIGH))
        assertTrue(gone.gone)
        assertNull(gone.subject)
        assertTrue(only(Intent.Delete("t_fern")).canRetry)
    }

    @Test fun `a step that only changes places is not taken for done`() {
        val step = ws.copy(tasks = ws.tasks + Task("t_step", "Step", parent_id = "t_fern"))
        val moved = refusals(ops(Intent.SetParent("t_step", "t_fern", 2.0) to conflict), step).single()
        assertEquals(emptyList<Any>(), moved.fields)
        assertTrue(moved.canRetry)
    }

    @Test fun `tags are shown by the names they have or would have had`() {
        val (_, tagged) = refusals(
            ops(Intent.CreateTag("g_new", "garden") to refused, Intent.SetTags("t_fern", listOf("g_new", "g_gone"), listOf("g_home")) to behind("g_new")), ws,
        )
        assertEquals("home" to "garden", tagged.fields.single().let { it.now to it.yours })
        assertTrue(tagged.waiting)
    }

    @Test fun `a routine shows only what differs`() {
        val edit = only(Intent.SetDutyContent("d_bins", "Bins out", null, TaskType.ACTION, DutyCatchUp.ALL))
        assertEquals(listOf("Title", "If some get missed"), edit.fields.map { it.label })
        assertTrue(edit.sendsEverything)
        assertTrue(only(Intent.SetDutyContent("d_bins", "Bins", null, TaskType.ACTION, DutyCatchUp.NEXT)).alreadyDone)
    }

    @Test fun `a tag or link that is already there is taken for done`() {
        assertTrue(only(Intent.SetTags("t_fern", listOf("g_home"))).alreadyDone)
        val linked = ws.copy(tasks = ws.tasks + Task("t_soil", "Buy soil"), links = listOf(TaskLink("t_soil", "t_fern", LinkType.RELATED)))
        fun of(intent: Intent) = refusals(ops(intent to conflict), linked).single()
        assertTrue(of(Intent.AddLink("t_fern", "t_fern", "t_soil", LinkType.RELATED)).alreadyDone)
        assertTrue(of(Intent.RemoveLink("t_fern", "t_soil", "t_fern", LinkType.BLOCKS)).alreadyDone)
        val add = of(Intent.AddLink("t_fern", "t_soil", "t_fern", LinkType.BLOCKS))
        assertEquals("“Water the ferns” waits for “Buy soil”", add.subject)
        assertTrue(add.canRetry)
    }

    @Test fun `an undo held behind a refused change is not taken for done`() {
        val (_, unfocus) = refusals(ops(Intent.Focus("t_fern", "2099-01-01T00:00:00Z") to conflict, Intent.Focus("t_fern", null) to behind("t_fern")), ws)
        assertFalse(unfocus.alreadyDone)
        assertTrue(unfocus.waiting && unfocus.inRetryAll)
    }

    @Test fun `one that is already so is sent with the others about the same thing`() {
        val (high, low) = refusals(ops(Intent.SetPriority("t_fern", Priority.HIGH) to conflict, Intent.SetPriority("t_fern", Priority.LOW) to behind("t_fern")), ws)
        assertTrue(high.alreadyDone && high.inRetryAll && low.inRetryAll)
        // The link was stored the old way round.
        val linked = ws.copy(tasks = ws.tasks + Task("t_soil", "Buy soil"), links = listOf(TaskLink("t_soil", "t_fern", LinkType.RELATED)))
        val again = refusals(ops(Intent.RemoveLink("t_fern", "t_soil", "t_fern", LinkType.RELATED) to conflict, Intent.AddLink("t_fern", "t_fern", "t_soil", LinkType.RELATED) to refused), linked)
        assertTrue(again.all { it.inRetryAll })
        assertFalse(only(Intent.SetPriority("t_fern", Priority.HIGH)).inRetryAll)
    }

    @Test fun `focusing shows the nap it would end, and napping the focus`() {
        val asleep = ws.copy(tasks = listOf(Task("t_fern", "Fern", defer_kind = DeferKind.SOMEDAY)))
        val focus = refusals(ops(Intent.Focus("t_fern", "2099-01-01T00:00:00Z") to conflict), asleep).single()
        assertEquals("Someday" to "Awake", focus.fields.last().let { it.now to it.yours })
        val focused = ws.copy(tasks = listOf(Task("t_fern", "Fern", focused_until = "2099-01-01T00:00:00Z")))
        val nap = refusals(ops(Intent.Defer("t_fern", DeferKind.SOMEDAY) to conflict), focused).single()
        assertEquals("Not focused", nap.fields.last().yours)
    }

    // ---- The screen ----

    private var shown by mutableStateOf(emptyList<RetainedOp>())
    private val retried = mutableListOf<Pair<Long, Set<EditPart>?>>()
    private val discarded = mutableListOf<Long>()
    private var all = ""

    private fun show(vararg changes: Pair<Intent, RetainedReason>) {
        shown = ops(*changes)
        rule.setContent {
            AlongsideTheme(darkTheme = false, expressive = true) {
                ReviewScreen(shown, ws, ReviewActions({ id, parts -> retried += id to parts }, { discarded += it }, { seen, parts -> all += "retry ${seen.size} $parts" }, { all += "discard ${it.size}" }, {}))
            }
        }
    }

    @Test fun `only the chosen parts are sent`() {
        show(Intent.SetContent("t_fern", title = "Ferns", setNotes = true, notes = "Mine") to conflict)
        rule.onNode(isToggleable() and hasText("Title")).performClick()
        rule.onNodeWithText("Use mine").performClick()
        assertEquals(listOf(1L to EditPart.entries.toSet() - EditPart.TITLE), retried.toList())
        rule.onNode(isToggleable() and hasText("Notes")).performClick()
        rule.onNodeWithText("Use mine").assertIsNotEnabled()
        rule.onNodeWithText("Keep current").performClick()
        assertEquals(listOf(1L), discarded)
    }

    @Test fun `what is left out stays out when the screen is rebuilt and when all are sent`() {
        var sent = emptyMap<Long, Set<EditPart>>()
        shown = ops(Intent.SetContent("t_fern", title = "Ferns", setNotes = true, notes = "Mine") to conflict, Intent.Delete("t_fern") to behind("t_fern"))
        val restoration = StateRestorationTester(rule)
        restoration.setContent {
            AlongsideTheme(darkTheme = false, expressive = true) { ReviewScreen(shown, ws, ReviewActions({ _, _ -> }, {}, { _, parts -> sent = parts }, {}, {})) }
        }
        rule.onNode(isToggleable() and hasText("Title")).performClick()
        restoration.emulateSavedInstanceStateRestore()
        rule.onNode(isToggleable() and hasText("Title")).assertIsOff()
        rule.onNodeWithText("Try all again").performScrollTo().performClick()
        assertEquals(mapOf(1L to EditPart.entries.toSet() - EditPart.TITLE), sent)
    }

    @Test fun `a change that waits cannot be sent, and a discard that takes others asks first`() {
        show(Intent.Create("t_new", "New", "Buy soil", TaskType.ACTION) to refused, Intent.Create("t_step", "Step", null, TaskType.ACTION, parentId = "t_new") to behind("t_new"))
        rule.onAllNodesWithText("Try again").assertCountEquals(1)
        rule.onNodeWithText("Buy soil").assertExists()
        rule.onAllNodesWithText("Discard")[0].performClick()
        rule.onNodeWithText("Another change that only makes sense with it goes too.", substring = true).assertExists()
        assertEquals(emptyList<Long>(), discarded)
        rule.onNode(hasText("Discard") and hasAnyAncestor(isDialog())).performClick()
        assertEquals(listOf(1L), discarded)
    }

    @Test fun `taps are ignored for a moment after the list changes`() {
        show(Intent.SetPriority("t_fern", Priority.LOW) to conflict, Intent.Delete("t_fern") to refused)
        rule.mainClock.autoAdvance = false
        rule.runOnUiThread { shown = shown.drop(1); Snapshot.sendApplyNotifications() }
        rule.mainClock.advanceTimeBy(100)
        rule.onNodeWithText("Try again").assertIsNotEnabled()
        rule.mainClock.advanceTimeBy(700)
        rule.onNodeWithText("Try again").performClick()
        assertEquals(listOf(2L to null), retried.toList())
    }

    @Test fun `sending all leaves the ones with nothing to send`() {
        show(Intent.SetPriority("t_none", Priority.LOW) to conflict, Intent.SetPriority("t_fern", Priority.HIGH) to conflict)
        rule.onNodeWithText("Try all again").performScrollTo().assertIsNotEnabled()
        // An earlier change to the same task is sent too, and could undo it.
        rule.runOnIdle { shown = ops(Intent.SetPriority("t_fern", Priority.LOW) to conflict, Intent.SetPriority("t_fern", Priority.HIGH) to conflict, Intent.Delete("t_none") to conflict) }
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(700)
        rule.onNodeWithText("Try all again").performScrollTo().performClick()
        assertEquals("retry 2 {}", all)
    }

    @Test fun `all of them can be decided at once`() {
        show(Intent.SetPriority("t_fern", Priority.LOW) to conflict, Intent.Delete("t_fern") to refused)
        rule.onNodeWithText("Try all again").performClick()
        rule.onNodeWithText("Discard all").performClick()
        assertEquals("retry 2 {}", all)
        rule.onNode(hasText("Discard all") and hasAnyAncestor(isDialog())).performClick()
        assertEquals("retry 2 {}discard 2", all)
    }
}
