package com.atonal440.alongside

import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyCatchUp
import com.atonal440.alongside.data.TaskType
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.AffectedRow
import com.atonal440.alongside.data.sync.Decision
import com.atonal440.alongside.data.sync.EditPart
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.QueuedOp
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.data.sync.RetainedReason
import com.atonal440.alongside.data.sync.afterDiscarding
import com.atonal440.alongside.data.sync.byWhenMade
import com.atonal440.alongside.data.sync.dependsOnOutcomeOf
import com.atonal440.alongside.data.sync.inSendingOrder
import com.atonal440.alongside.data.sync.isWaitingBehindRefusal
import com.atonal440.alongside.data.sync.narrowedTo
import com.atonal440.alongside.data.sync.retainedGroup
import org.junit.Assert.assertEquals
import org.junit.Test

/** The rules for deciding on refused changes one at a time. The same cases as in `pwa/test/sync/retained.test.ts`. */
class RetainedTest {
    private val refused = RetainedReason.Rejected(422, "No.")
    private val conflict = RetainedReason.Conflict(409, "Changed.", 5)
    private fun behind(id: String) = RetainedReason.Dependency(id, "Held.")
    private val all = ArrayList<RetainedOp>()

    private fun retain(intent: Intent, reason: RetainedReason, at: String = "2026-10-02T09:00:00.000Z"): RetainedOp {
        val id = all.size + 1L
        return RetainedOp(id, QueuedOp(id, "c_$id", intent, null, at), reason).also { all += it }
    }

    private fun create(id: String, project: String? = null, parent: String? = null, waitingOn: List<String> = emptyList()) =
        Intent.Create(id, id, null, TaskType.ACTION, projectId = project, parentId = parent, waitingOn = waitingOn)
    private fun title(id: String, title: String) = Intent.SetContent(id, title = title)
    private fun retry(target: RetainedOp) = retainedGroup(all, target, Decision.RETRY).map { it.id }
    private fun discard(target: RetainedOp) = retainedGroup(all, target, Decision.DISCARD).map { it.id }
    private fun waiting() = all.map { isWaitingBehindRefusal(it, all) }

    @Test fun `a refused create takes everything that needs it, in the order it was made`() {
        val root = retain(Intent.CreateProject("p_new1", "One"), refused)
        retain(Intent.CreateProject("p_new2", "Two", parentId = "p_new1"), behind("p_new1"))
        retain(create("t_new1", project = "p_new2"), behind("p_new1"))
        retain(Intent.SetProject("t_new1", "p_new1"), behind("p_new1"))
        assertEquals(listOf(1L, 2, 3, 4), retry(root))
        assertEquals(listOf(1L, 2, 3, 4), discard(root))
    }

    @Test fun `a change that also needs another refused create stays until that one is decided`() {
        retain(create("t_aaa"), refused)
        val second = retain(create("t_bbb"), refused)
        retain(Intent.AddLink("t_bbb", "t_aaa", "t_bbb", com.atonal440.alongside.data.LinkType.BLOCKS), behind("t_aaa"))
        assertEquals(listOf(2L), retry(second))
        all.remove(second)
        assertEquals(listOf(1L, 3), retry(all[0]))
    }

    @Test fun `a create goes ahead of what needs it even when the clock was set back in between`() {
        val root = retain(Intent.CreateProject("p_new1", "One"), refused)
        retain(create("t_new1", project = "p_new1"), behind("p_new1"), "2026-10-02T09:05:00.000Z")
        retain(create("t_new2", parent = "t_new1"), behind("p_new1"), "2026-10-02T09:01:00.000Z")
        assertEquals(listOf(1L, 2, 3), retry(root))
        assertEquals(listOf(1L, 2, 3), inSendingOrder(all).map { it.id })
    }

    @Test fun `a later change to a task is never sent ahead of an earlier one`() {
        val root = retain(Intent.CreateProject("p_new1", "One"), refused)
        retain(Intent.SetProject("t_abc", "p_new1"), behind("p_new1"))
        retain(Intent.SetProject("t_abc", "p_home"), behind("p_new1"))
        retain(Intent.SetProject("t_abc", "p_new1"), behind("p_new1"))
        assertEquals(listOf(1L, 2), retry(root))
        all.removeAll { it.id < 3 }
        assertEquals(listOf(false, true), waiting())
    }

    @Test fun `changes held behind a refused edit are decided one by one`() {
        retain(title("t_abc", "A"), conflict)
        retain(title("t_abc", "B"), behind("t_abc"))
        retain(Intent.Delete("t_abc"), behind("t_abc"))
        assertEquals(listOf(false, true, true), waiting())
        assertEquals(listOf(1L), retry(all[0]))
        assertEquals(listOf(1L), discard(all[0]))
        all.removeAt(0)
        assertEquals(listOf(false, true), waiting())
    }

    @Test fun `a change refused again after a retry keeps its place ahead of later ones`() {
        retain(Intent.Delete("t_abc"), behind("t_abc"), "2026-10-02T09:05:00.000Z")
        retain(title("t_abc", "A"), conflict)
        assertEquals(listOf(true, false), waiting())
        assertEquals(listOf(2L, 1), all.sortedWith(byWhenMade).map { it.id })
    }

    @Test fun `the writes of one move are decided together, except one that waits for an older change`() {
        retain(Intent.SetParent("t_one", "t_parent", 1.0), conflict)
        retain(Intent.SetParent("t_two", "t_parent", 2.0, after = "t_one"), behind("t_one"))
        assertEquals(listOf(1L, 2), retry(all[0]))
        assertEquals(listOf(1L, 2), discard(all[0]))

        all.clear()
        val later = "2026-10-02T09:05:00.000Z"
        retain(Intent.SetParent("t_two", "t_parent", 5.0), conflict)
        retain(Intent.SetParent("t_two", "t_parent", 2.0, after = "t_one"), behind("t_two"), later)
        retain(Intent.SetParent("t_one", "t_parent", 1.0), conflict, later)
        assertEquals(listOf(3L), retry(all[2]))
    }

    @Test fun `a discarded task leaves the new tasks that only waited for it`() {
        val root = retain(create("t_first"), refused)
        retain(create("t_second", waitingOn = listOf("t_first", "t_other")), behind("t_first"))
        retain(create("t_step", parent = "t_first"), behind("t_first"))
        assertEquals(listOf(1L, 2, 3), retry(root))
        val group = retainedGroup(all, root, Decision.DISCARD)
        assertEquals(listOf(1L, 3), group.map { it.id })
        assertEquals(listOf("t_other"), (afterDiscarding(group, all).single().op.intent as Intent.Create).waitingOn)
    }

    @Test fun `a discarded early start leaves the new tasks that only waited for its task`() {
        val root = retain(Intent.StartDuty("d_water1", "t_early", "2026-10-02T12:00:00Z"), refused)
        retain(create("t_second", waitingOn = listOf("t_early", "t_other")), behind("d_water1"))
        retain(title("t_early", "Water it"), behind("d_water1"))
        val group = retainedGroup(all, root, Decision.DISCARD)
        assertEquals(listOf(1L, 3), group.map { it.id })
        assertEquals(listOf("t_other"), (afterDiscarding(group, all).single().op.intent as Intent.Create).waitingOn)
    }

    @Test fun `a discarded tag comes off what would have carried it`() {
        val root = retain(Intent.CreateTag("g_new", "Phone"), refused)
        retain(Intent.SetTags("t_abc", listOf("g_new")), behind("g_new"))
        retain(Intent.SetTags("t_def", listOf("g_new", "g_home")), behind("g_new"))
        retain(Intent.SetTags("t_ghi", listOf("g_new"), listOf("g_home")), behind("g_new"))
        val group = retainedGroup(all, root, Decision.DISCARD)
        assertEquals(listOf(1L, 2), group.map { it.id })
        assertEquals(
            listOf(Intent.SetTags("t_def", listOf("g_home")), Intent.SetTags("t_ghi", emptyList(), listOf("g_home"))),
            afterDiscarding(group, all).map { it.op.intent },
        )
    }

    @Test fun `a change depends on an earlier one that could undo what it is for`() {
        val (complete, reopen) = Intent.Complete("t_a") to Intent.Reopen("t_a")
        val focus = Intent.Focus("t_a", "2026-10-05T12:00:00Z")
        val wake = Intent.Defer("t_a", com.atonal440.alongside.data.DeferKind.NONE)
        assertEquals(listOf(true, true, false, false, false), listOf(
            reopen.dependsOnOutcomeOf(complete), wake.dependsOnOutcomeOf(focus), complete.dependsOnOutcomeOf(focus),
            complete.dependsOnOutcomeOf(title("t_a", "A")), reopen.dependsOnOutcomeOf(Intent.Complete("t_b")),
        ))
        assertEquals(true, reopen.dependsOnOutcomeOf(focus))
        val row = listOf(AffectedRow("task", "t_a", 1))
        assertEquals(listOf(true, true, false), listOf(
            Intent.SetProject("t_a", null).dependsOnOutcomeOf(Intent.DeleteProject("p_a", row)),
            Intent.SetTags("t_a", emptyList(), listOf("g_a")).dependsOnOutcomeOf(Intent.DeleteTag("g_a", row)),
            complete.dependsOnOutcomeOf(Intent.DeleteTag("g_a", row)),
        ))
    }

    @Test fun `part of an edit leaves the rest as it is now`() {
        val ws = Workspace(duties = listOf(Duty("d_a", "Now", notes = "Now notes", rrule = "FREQ=DAILY", dtstart = "2026-10-01T12:00:00Z")))
        assertEquals(
            Intent.SetContent("t_a", setNotes = true, notes = "n"),
            Intent.SetContent("t_a", title = "T", setNotes = true, notes = "n").narrowedTo(setOf(EditPart.NOTES), ws),
        )
        assertEquals(
            Intent.SetDutyContent("d_a", "Mine", "Now notes", TaskType.ACTION, DutyCatchUp.NEXT, tagIds = listOf("g_x")),
            Intent.SetDutyContent("d_a", "Mine", "Old", TaskType.PLAN, DutyCatchUp.ALL, setEstimate = true, estimateMinutes = 5, tagIds = listOf("g_x"))
                .narrowedTo(setOf(EditPart.TITLE, EditPart.TAGS), ws),
        )
    }
}
