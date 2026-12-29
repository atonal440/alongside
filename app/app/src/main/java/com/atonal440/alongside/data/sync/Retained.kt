package com.atonal440.alongside.data.sync

import com.atonal440.alongside.data.Workspace

/**
 * Deciding on refused changes one at a time: the same rules as `pwa/src/sync/retained.ts`, checked by
 * `shared/sync-parity-cases.json`. All of it is pure; [SyncEngine] does the storing.
 */

/**
 * Orders retained changes by when the person made them. The retained id alone is not enough: a change that is retried
 * and refused again gets a new id, behind changes made after it. Commands from one save share a time, so there the
 * refused one goes ahead of those held behind it.
 */
val byWhenMade: Comparator<RetainedOp> =
    compareBy<RetainedOp> { it.op.createdAt }.thenBy { it.reason is RetainedReason.Dependency }.thenBy { it.id }

/** What [Intent.needs] names, without the rows it only moves along: a retry lists whichever there are by then. */
private fun Intent.namedNeeds(): List<String> = when (this) {
    is Intent.SetProject -> copy(affected = emptyList())
    is Intent.DeleteProject -> copy(affected = emptyList())
    is Intent.DeleteTag -> copy(affected = emptyList())
    else -> this
}.needs

/** True when [earlier] was made before [later] and writes something it writes or needs, so sending [later] first would get it refused, or undone. */
private fun comesFirst(earlier: RetainedOp, later: RetainedOp): Boolean {
    if (earlier.id == later.id || byWhenMade.compare(earlier, later) >= 0) return false
    val uses = later.op.intent.writes + later.op.intent.namedNeeds()
    return earlier.op.intent.writes.any { it in uses }
}

/**
 * True while a held-back change still has the refused change it was held behind, another one held behind the same, or
 * any that writes what it uses, made before it. Those are decided first, so that retries keep the order the changes
 * were made in; once they are retried or discarded, this one can be retried on its own.
 */
fun isWaitingBehindRefusal(retained: RetainedOp, all: List<RetainedOp>): Boolean {
    val dependsOn = (retained.reason as? RetainedReason.Dependency ?: return false).dependsOn
    return all.any { other ->
        other.id != retained.id && byWhenMade.compare(other, retained) < 0 &&
            ((other.reason as? RetainedReason.Dependency)?.dependsOn == dependsOn || other.op.intent.taskId == dependsOn || comesFirst(other, retained))
    }
}

/** True for a change that has nothing left to say without this tag. Other changes lose just the tag. */
private fun Intent.isOnlyForTag(tag: String): Boolean = when (this) {
    is Intent.RenameTag, is Intent.DeleteTag -> taskId == tag
    is Intent.SetTags -> add == listOf(tag) && remove.isEmpty()
    else -> false
}

/** The list a write puts something in its place in, or null for any other write. */
private fun Intent.placedIn(): String? = when (this) {
    is Intent.SetParent -> "task $parentId"
    is Intent.SetProjectParent -> "project $parentId"
    is Intent.EditFilter -> if (position != null) "filter" else null
    else -> null
}

/** True for two of the writes that order one list. */
private fun isSameMove(a: RetainedOp, b: RetainedOp): Boolean =
    a.op.createdAt == b.op.createdAt && a.op.intent.placedIn().let { it != null && it == b.op.intent.placedIn() }

/** True when [r] was held back and needs something that [member] creates. */
private fun needsCreated(r: RetainedOp, member: RetainedOp): Boolean =
    r.reason is RetainedReason.Dependency && member.op.intent.created.let { it != null && it in r.op.intent.namedNeeds() }

/**
 * This change without what [given] would have created, when the person gives that up: a change loses just the tag, and a
 * new task no longer waits on the task. Anything else that needs it goes along with it instead ([retainedGroup]).
 */
private fun Intent.without(given: Intent): Intent = when {
    given is Intent.CreateTag -> withTagReplaced(given.taskId, null)
    given is Intent.Create && this is Intent.Create -> copy(waitingOn = waitingOn - given.taskId)
    given is Intent.StartDuty && this is Intent.Create -> copy(waitingOn = waitingOn - given.madeId)
    else -> this
}

enum class Decision { RETRY, DISCARD }

/**
 * What is queued again or discarded together with [target], in the order it was made. A refused create takes the
 * changes that need what it creates, and those that need what they create in turn. Other changes held behind it stay for
 * the person to decide. The writes of one move go together. A retry also leaves out a change that another one, still
 * undecided, [comesFirst] for.
 */
fun retainedGroup(all: List<RetainedOp>, target: RetainedOp, decision: Decision): List<RetainedOp> {
    val group = linkedMapOf(target.id to target)
    fun goesWith(r: RetainedOp, member: RetainedOp): Boolean {
        if (isSameMove(r, member)) return true
        if (decision == Decision.RETRY) return needsCreated(r, member)
        val given = member.op.intent
        if (given is Intent.CreateTag) return r.op.intent.isOnlyForTag(given.taskId)
        return needsCreated(r.copy(op = r.op.copy(intent = r.op.intent.without(given))), member)
    }
    fun belongs(r: RetainedOp) = group.values.any { goesWith(r, it) } &&
        (decision == Decision.DISCARD || all.none { it.id !in group && comesFirst(it, r) })
    // Until nothing is added: a member can bring in a change that sorts before it, if the clock was set back in between.
    val ordered = all.sortedWith(byWhenMade)
    do {
        val size = group.size
        for (r in ordered) if (r.id !in group && belongs(r)) group[r.id] = r
    } while (group.size != size)
    return inSendingOrder(group.values)
}

/** The order to queue them in: as they were made, but a create always ahead of what needs it, whatever the clock said. */
fun inSendingOrder(ops: Collection<RetainedOp>): List<RetainedOp> {
    val sorted = LinkedHashMap<Long, RetainedOp>()
    fun place(r: RetainedOp) {
        if (r.id in sorted) return
        for (creator in ops) if (creator.id != r.id && needsCreated(r, creator)) place(creator)
        sorted[r.id] = r
    }
    ops.sortedWith(byWhenMade).forEach(::place)
    return sorted.values.toList()
}

/** What stays for review once [group] is discarded, without what it would have created. */
fun afterDiscarding(group: List<RetainedOp>, all: List<RetainedOp>): List<RetainedOp> {
    val gone = group.mapTo(HashSet()) { it.id }
    val given = group.map { it.op.intent }.filter { it.created != null }
    return all.filter { it.id !in gone }.map { r ->
        val intent = given.fold(r.op.intent) { left, created -> left.without(created) }
        if (intent == r.op.intent) r else r.copy(op = r.op.copy(intent = intent))
    }
}

private enum class Aspect { STATUS, NAP, FOCUS, LINK, NEXT }

/** What a change can alter of the thing it writes: for most, whatever another of its own kind would. */
private fun Intent.alters(): Set<Any> = when (this) {
    is Intent.Complete, is Intent.Reopen -> setOf(Aspect.STATUS, Aspect.NAP, Aspect.FOCUS)
    is Intent.Defer, is Intent.Focus -> setOf(Aspect.NAP, Aspect.FOCUS)
    is Intent.AddLink, is Intent.RemoveLink -> setOf(Aspect.LINK)
    is Intent.SetDutyNext, is Intent.StartDuty -> setOf(Aspect.NEXT)
    // These also take what they delete off other things, and an archived project's routines are paused.
    is Intent.DeleteProject -> setOf(this::class, Intent.SetProject::class, Intent.SetDutyStatus::class)
    is Intent.DeleteTag -> setOf(this::class, Intent.SetTags::class, Intent.SetDutyContent::class)
    else -> setOf(this::class)
}

/**
 * Whether [earlier], which is still to be sent, bears on what this change is for. If so, whether this one is needed
 * can't be told yet: an undo looks done until what it undoes goes through.
 */
fun Intent.dependsOnOutcomeOf(earlier: Intent): Boolean {
    val purpose = when (this) {
        // Only an open task can be completed, so it is sent again only for that. Reopening also wakes an open one.
        is Intent.Complete -> setOf(Aspect.STATUS)
        is Intent.Defer -> setOf(Aspect.NAP)
        is Intent.Focus -> setOf(Aspect.FOCUS)
        else -> alters()
    }
    return earlier.writes.any { it in writes } && earlier.alters().any { it in purpose }
}

/** The parts of an edit that can be kept or left out one by one ([narrowedTo]). */
enum class EditPart { TITLE, NOTES, KICKOFF, SESSION_LOG, AVAILABLE_FROM, DEADLINE, KIND, CATCH_UP, PRIORITY, ESTIMATE, TAGS, STEPS, LEAD_DAYS, QUERY }

/** This edit with only [parts] of it. What is left out stays as [ws] has it, also where the command replaces it all. */
fun Intent.narrowedTo(parts: Set<EditPart>, ws: Workspace): Intent = when (this) {
    is Intent.SetContent -> copy(
        title = title.takeIf { EditPart.TITLE in parts },
        setNotes = setNotes && EditPart.NOTES in parts,
        setKickoffNote = setKickoffNote && EditPart.KICKOFF in parts,
        setSessionLog = setSessionLog && EditPart.SESSION_LOG in parts,
    )
    is Intent.SetDates -> copy(
        setAvailableFrom = setAvailableFrom && EditPart.AVAILABLE_FROM in parts,
        setDeadline = setDeadline && EditPart.DEADLINE in parts,
    )
    is Intent.SetDutyContent -> ws.duty(taskId)?.let { duty ->
        copy(
            title = if (EditPart.TITLE in parts) title else duty.title,
            notes = if (EditPart.NOTES in parts) notes else duty.notes,
            taskType = if (EditPart.KIND in parts) taskType else duty.task_type,
            catchUp = if (EditPart.CATCH_UP in parts) catchUp else duty.catch_up,
            priority = priority.takeIf { EditPart.PRIORITY in parts },
            setEstimate = setEstimate && EditPart.ESTIMATE in parts,
            estimateMinutes = estimateMinutes.takeIf { EditPart.ESTIMATE in parts },
            tagIds = tagIds.takeIf { EditPart.TAGS in parts },
            steps = steps.takeIf { EditPart.STEPS in parts },
            leadDays = leadDays.takeIf { EditPart.LEAD_DAYS in parts },
        )
    } ?: this
    is Intent.EditFilter -> copy(title = title.takeIf { EditPart.TITLE in parts }, query = query.takeIf { EditPart.QUERY in parts })
    else -> this
}
