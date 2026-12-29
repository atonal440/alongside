package com.atonal440.alongside.domain

import androidx.compose.runtime.Immutable
import com.atonal440.alongside.data.DeferKind
import com.atonal440.alongside.data.DutyCatchUp
import com.atonal440.alongside.data.DutyStatus
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.data.writeSteps
import com.atonal440.alongside.data.LinkType
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.ProjectStatus
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.TaskType
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.Decision
import com.atonal440.alongside.data.sync.EditPart
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.data.sync.RetainedReason
import com.atonal440.alongside.data.sync.byWhenMade
import com.atonal440.alongside.data.sync.isWaitingBehindRefusal
import com.atonal440.alongside.data.sync.retainedGroup
import java.time.Instant

/**
 * One thing a refused change sets: what it is now and what the person made it. [now] is null for something new.
 * [part] says it can be kept or left out on its own.
 */
@Immutable
data class RefusedField(val label: String, val now: String?, val yours: String, val differs: Boolean = true, val part: EditPart? = null)

/** A refused change as the review shows it. */
@Immutable
data class Refusal(
    val id: Long,
    /** What was changed, by name; null when that is not known here. */
    val subject: String?,
    val change: String,
    val reason: String,
    val conflict: Boolean,
    val fields: List<RefusedField>,
    /** What it changes was deleted, so it can only be dismissed. */
    val gone: Boolean,
    /** Another refused change has to be decided first. */
    val waiting: Boolean,
    /** How many other refused changes are sent, or discarded, along with it. */
    val sentAlong: Int,
    val discardedAlong: Int,
    /** The whole edit is sent, so what differs may also be a change made elsewhere. */
    val sendsEverything: Boolean,
    /** Discarding it loses something that exists nowhere else. */
    val creates: Boolean,
) {
    /** The parts to choose between. One difference is not a choice: that is what sending or discarding it decides. */
    val choices: Set<EditPart>
        get() = fields.filter { it.differs }.mapNotNull { it.part }.toSet().takeIf { it.size > 1 }.orEmpty()

    /** Everything already is as the person wanted it. Not said while an earlier change waits: that one could still undo it. */
    val alreadyDone: Boolean get() = !waiting && fields.areAlreadySo()
    val canRetry: Boolean get() = !gone && !waiting && !alreadyDone
}

private fun List<RefusedField>.areAlreadySo() = isNotEmpty() && all { it.now != null && !it.differs }

/** Whether sending [intent] would change nothing in [ws]. [ops] are the refused changes, for what they would have made. */
fun isAlreadySo(intent: Intent, ops: List<RetainedOp>, ws: Workspace): Boolean = Names(ops, ws).fields(intent).areAlreadySo()

/** The refused changes in the order they were made, each against what [ws] holds now. */
fun refusals(ops: List<RetainedOp>, ws: Workspace): List<Refusal> {
    val names = Names(ops, ws)
    return ops.sortedWith(byWhenMade).map { r ->
        val intent = r.op.intent
        Refusal(
            id = r.id,
            subject = names.subject(intent),
            change = intent.describe(),
            reason = r.reason.message,
            conflict = r.reason is RetainedReason.Conflict,
            fields = names.fields(intent),
            gone = isGone(intent, ws) && !names.willExist(intent),
            waiting = isWaitingBehindRefusal(r, ops),
            sentAlong = retainedGroup(ops, r, Decision.RETRY).size - 1,
            discardedAlong = retainedGroup(ops, r, Decision.DISCARD).size - 1,
            sendsEverything = intent is Intent.SetDutyContent,
            creates = intent.creates,
        )
    }
}

private fun isGone(intent: Intent, ws: Workspace): Boolean = when {
    intent.creates -> false
    intent is Intent.AddLink -> ws.task(intent.fromId) == null || ws.task(intent.toId) == null
    intent is Intent.RemoveLink -> ws.task(intent.fromId) == null || ws.task(intent.toId) == null
    else -> when (intent.entity) {
        "project" -> ws.project(intent.taskId) == null
        "duty" -> ws.duty(intent.taskId) == null
        "tag" -> ws.tag(intent.taskId) == null
        "filter" -> ws.filter(intent.taskId) == null
        else -> ws.task(intent.taskId) == null
    }
}

private fun shown(at: Instant?, none: String) = at?.let(::friendlyStamp) ?: none
private fun shown(text: String?) = text?.takeIf { it.isNotBlank() } ?: "None"
private fun shown(minutes: Int?) = minutes?.let(::formatEstimate) ?: "None"
private fun shown(point: TemporalPoint?, stored: String?) = when (point) {
    is TemporalPoint.OnDate -> friendlyDay(point.date, withDayNumber = true)
    is TemporalPoint.At -> friendlyStamp(point.at, point.zone)
    null -> shown(stored)
}
private fun shown(steps: List<DutyStep>) = shown(steps.joinToString(", ") { if (it.dayOffset == null) it.title else "${it.title} (${stepDayLabel(it.dayOffset).replaceFirstChar(Char::lowercase)})" })
private fun shown(kind: TaskType) = if (kind == TaskType.PLAN) "Plan" else "Action"
private fun shown(catchUp: DutyCatchUp) = if (catchUp == DutyCatchUp.ALL) "Every one" else "Only the latest"
private fun shownDue(date: String?, allDay: Boolean?): String {
    val at = parseInstant(date) ?: return shown(date)
    return if (allDay == true) friendlyDay(dueDayOf(at, true), withDayNumber = true) else friendlyStamp(at)
}
private fun shownDefer(kind: DeferKind, until: String?) = when (kind) {
    DeferKind.NONE -> "Awake"
    DeferKind.SOMEDAY -> "Someday"
    DeferKind.UNTIL -> "Until ${shown(parseInstant(until), "later")}"
}
private val DutyStatus.label get() = when (this) { DutyStatus.ACTIVE -> "Running"; DutyStatus.PAUSED -> "Paused"; DutyStatus.ENDED -> "Ended" }

/** Names things by the workspace, or by the refused change that would have made them. */
private class Names(ops: List<RetainedOp>, private val ws: Workspace) {
    private val planned: Map<String, String> = ops.mapNotNull { (_, op) ->
        when (val intent = op.intent) {
            is Intent.Create -> intent.taskId to intent.title
            is Intent.CreateProject -> intent.taskId to intent.title
            is Intent.CreateDuty -> intent.taskId to intent.title
            is Intent.CreateTag -> intent.taskId to intent.title
            is Intent.CreateFilter -> intent.taskId to intent.title
            is Intent.StartDuty -> ws.duty(intent.taskId)?.let { intent.madeId to it.title }
            else -> null
        }
    }.toMap()

    fun task(id: String?) = id?.let { ws.task(it)?.title ?: planned[it] }
    fun project(id: String?) = if (id == null) "No project" else if (ws.project(id) != null) ws.pathTitle(id) else planned[id] ?: "A deleted project"
    fun tags(ids: Collection<String>) = ids.map { ws.tag(it)?.title ?: planned[it] ?: "an unknown tag" }.sorted()

    /** A create that is refused too would make what this changes. */
    fun willExist(intent: Intent) = when (intent) {
        is Intent.AddLink -> task(intent.fromId) != null && task(intent.toId) != null
        is Intent.RemoveLink -> task(intent.fromId) != null && task(intent.toId) != null
        else -> intent.taskId in planned
    }

    fun subject(intent: Intent): String? = when (intent) {
        is Intent.AddLink -> link(intent.canonicalFrom, intent.canonicalTo, intent.linkType)
        is Intent.RemoveLink -> link(intent.fromId, intent.toId, intent.linkType)
        // These say it themselves.
        is Intent.Create, is Intent.CreateDuty, is Intent.CreateProject, is Intent.CreateTag, is Intent.CreateFilter -> null
        else -> planned[intent.taskId] ?: when (intent.entity) {
            "project" -> ws.project(intent.taskId)?.title
            "duty" -> ws.duty(intent.taskId)?.title
            "tag" -> ws.tag(intent.taskId)?.title
            "filter" -> ws.filter(intent.taskId)?.title
            else -> ws.task(intent.taskId)?.title
        }
    }

    private fun link(from: String, to: String, type: LinkType): String? {
        val a = task(from) ?: return null
        val b = task(to) ?: return null
        return if (type == LinkType.BLOCKS) "“$b” waits for “$a”" else "“$a” and “$b”"
    }

    fun fields(intent: Intent): List<RefusedField> {
        fun field(label: String, now: String, yours: String, part: EditPart? = null, differs: Boolean = now != yours) = RefusedField(label, now, yours, differs, part)
        // Compared as stored: "None" is also something a person can write.
        fun text(label: String, now: String?, yours: String?, part: EditPart) =
            field(label, shown(now), shown(yours), part, differs = now?.takeIf { it.isNotBlank() } != yours?.takeIf { it.isNotBlank() })
        fun made(label: String, value: String?) = value?.takeIf { it.isNotBlank() }?.let { RefusedField(label, null, it) }

        when (intent) {
            is Intent.Create -> return listOfNotNull(
                made("Notes", intent.notes),
                made("Kickoff note", intent.kickoffNote),
                intent.dueDate?.let { made("Due", shownDue(it, intent.dueAllDay)) },
                intent.projectId?.let { made("Project", project(it)) },
                intent.parentId?.let { made("Step of", task(it)) },
            )
            is Intent.CreateDuty -> return listOfNotNull(made("Notes", intent.notes), intent.steps?.takeIf { it.isNotEmpty() }?.let { made("Steps", shown(it)) }, intent.projectId?.let { made("Project", project(it)) })
            is Intent.SetDutyContent -> {
                val duty = ws.duty(intent.taskId) ?: return emptyList()
                return listOfNotNull(
                    field("Title", duty.title, intent.title, EditPart.TITLE),
                    text("Notes", duty.notes, intent.notes, EditPart.NOTES),
                    field("Kind", shown(duty.task_type), shown(intent.taskType), EditPart.KIND),
                    field("If some get missed", shown(duty.catch_up), shown(intent.catchUp), EditPart.CATCH_UP),
                    intent.priority?.let { field("Priority", duty.priority.label, it.label, EditPart.PRIORITY) },
                    if (intent.setEstimate) field("Estimate", shown(duty.estimate_minutes), shown(intent.estimateMinutes), EditPart.ESTIMATE) else null,
                    intent.tagIds?.let { tagField(duty.tagIds, it) },
                    intent.steps?.let { field("Steps", shown(duty.stepList), shown(it), EditPart.STEPS, differs = writeSteps(it) != duty.steps) },
                    intent.leadDays?.let { field("Days early", duty.lead_days.toString(), it.toString(), EditPart.LEAD_DAYS) },
                )
                    // The command carries all of them, so the ones that are the same say nothing.
                    .let { all -> all.filter { it.differs }.ifEmpty { all.take(1) } }
            }
            is Intent.SetDutyStatus -> return listOfNotNull(ws.duty(intent.taskId)?.let { field("Status", it.status.label, intent.status.label) })
            is Intent.SetDutyNext -> return listOfNotNull(ws.duty(intent.taskId)?.let { duty ->
                val yours = intent.next?.let { occurrenceLabel(it, duty) } ?: "After ${occurrenceLabel(intent.notBefore, duty)}"
                // Without a date of its own, it is done once the series is past what was to be skipped.
                val differs = if (intent.next != null) duty.next_occurrence_at != intent.next else duty.next_occurrence_at.let { it == null || it < intent.notBefore }
                field("Next", duty.next_occurrence_at?.let { occurrenceLabel(it, duty) } ?: "None", yours, differs = differs)
            })
            is Intent.StartDuty -> return listOfNotNull(ws.duty(intent.taskId)?.let { made("Due", occurrenceLabel(intent.occurrenceAt, it)) })
            is Intent.RenameProject -> return listOfNotNull(ws.project(intent.taskId)?.let { field("Name", it.title, intent.title) })
            is Intent.SetProjectStatus -> return listOfNotNull(ws.project(intent.taskId)?.let {
                fun shown(status: ProjectStatus) = if (status == ProjectStatus.ARCHIVED) "Archived" else "Open"
                field("Status", shown(it.status), shown(intent.status))
            })
            is Intent.SetProjectParent -> return listOfNotNull(ws.project(intent.taskId)?.let {
                fun shown(id: String?) = if (id == null) "Top level" else project(id)
                field("Inside", shown(it.parent_id), shown(intent.parentId), differs = it.parent_id != intent.parentId)
            }?.takeIf { it.differs || intent.position == null })
            is Intent.RenameTag -> return listOfNotNull(ws.tag(intent.taskId)?.let { field("Name", it.title, intent.title) })
            is Intent.EditFilter -> {
                val filter = ws.filter(intent.taskId) ?: return emptyList()
                fun shown(query: TaskQuery) = query.describe(ws).joinToString(", ").ifEmpty { "All tasks" }
                val stored = (readStoredQuery(filter.query_json) as? StoredQuery.Read)?.query
                return listOfNotNull(
                    intent.title?.let { field("Name", filter.title, it, EditPart.TITLE) },
                    intent.query?.let { field("Shows", stored?.let(::shown) ?: "Made by a newer version of the app", shown(it), EditPart.QUERY, differs = it != stored) },
                ).takeUnless { all -> intent.position != null && all.none { it.differs } }.orEmpty()
            }
            is Intent.AddLink -> return listOf(linkField(isLinked(intent.canonicalFrom, intent.canonicalTo, intent.linkType), true))
            // Named as it is stored, so only that one counts.
            is Intent.RemoveLink -> return listOf(linkField(ws.links.any { it.from_task_id == intent.fromId && it.to_task_id == intent.toId && it.link_type == intent.linkType }, false))
            else -> Unit
        }
        val task = ws.task(intent.taskId) ?: return emptyList()
        return when (intent) {
            is Intent.SetContent -> listOfNotNull(
                intent.title?.let { field("Title", task.title, it, EditPart.TITLE) },
                if (intent.setNotes) text("Notes", task.notes, intent.notes, EditPart.NOTES) else null,
                if (intent.setKickoffNote) text("Kickoff note", task.kickoff_note, intent.kickoffNote, EditPart.KICKOFF) else null,
                if (intent.setSessionLog) text("Carry-forward note", task.session_log, intent.sessionLog, EditPart.SESSION_LOG) else null,
            )
            is Intent.SetDates -> listOfNotNull(
                if (intent.setAvailableFrom) dateField("Opens", task.available_from, intent.availableFrom, EditPart.AVAILABLE_FROM) else null,
                if (intent.setDeadline) dateField("Deadline", task.deadline, intent.deadline, EditPart.DEADLINE) else null,
            )
            is Intent.SetType -> listOf(field("Kind", shown(task.task_type), shown(intent.taskType)))
            is Intent.SetPriority -> listOf(field("Priority", task.priority.label, intent.priority.label))
            is Intent.SetEstimate -> listOf(field("Estimate", shown(task.estimate_minutes), shown(intent.estimateMinutes)))
            is Intent.SetTags -> listOf(tagField(task.tagIds, (task.tagIds - intent.remove.toSet() + intent.add).distinct()).copy(part = null))
            is Intent.SetDue -> listOf(
                field(
                    "Due", shownDue(task.due_date, task.due_all_day), shownDue(intent.dueDate, intent.dueAllDay),
                    differs = parseInstant(task.due_date) != parseInstant(intent.dueDate) || (intent.dueDate != null && (task.due_all_day == true) != (intent.dueAllDay == true)),
                ),
            )
            is Intent.SetProject -> listOf(field("Project", project(task.project_id), project(intent.projectId), differs = task.project_id != intent.projectId))
            is Intent.SetParent -> {
                fun shown(id: String?) = if (id == null) "Its own task" else task(id) ?: "A deleted task"
                listOf(field("Step of", shown(task.parent_id), shown(intent.parentId), differs = task.parent_id != intent.parentId))
                    // A step that only changes places has nothing to compare.
                    .filter { it.differs || intent.parentId == null }
            }
            is Intent.Defer -> listOfNotNull(
                field(
                    "Nap", shownDefer(task.defer_kind, task.defer_until), shownDefer(intent.kind, intent.until),
                    differs = task.defer_kind != intent.kind || (intent.kind == DeferKind.UNTIL && parseInstant(task.defer_until) != parseInstant(intent.until)),
                ),
                // Napping ends a focus.
                parseInstant(task.focused_until)?.takeIf { intent.kind != DeferKind.NONE && it > Clock.now() }?.let { field("Focused until", friendlyStamp(it), "Not focused") },
            )
            is Intent.Focus -> listOfNotNull(
                field(
                    "Focused until", shown(parseInstant(task.focused_until), "Not focused"), shown(parseInstant(intent.focusedUntil), "Not focused"),
                    differs = parseInstant(task.focused_until) != parseInstant(intent.focusedUntil),
                ),
                // Focusing ends a nap.
                if (intent.focusedUntil == null || task.defer_kind == DeferKind.NONE || (task.defer_kind == DeferKind.UNTIL && parseInstant(task.defer_until)?.let { it <= Clock.now() } == true)) null
                else field("Nap", shownDefer(task.defer_kind, task.defer_until), "Awake"),
            )
            is Intent.Complete, is Intent.Reopen -> {
                fun shown(status: TaskStatus) = if (status == TaskStatus.DONE) "Done" else "Open"
                listOf(field("Status", shown(task.status), if (intent is Intent.Complete) "Done" else "Open"))
            }
            else -> emptyList()
        }
    }

    private fun isLinked(from: String, to: String, type: LinkType) = ws.links.any {
        it.link_type == type && ((it.from_task_id == from && it.to_task_id == to) || (type == LinkType.RELATED && it.from_task_id == to && it.to_task_id == from))
    }

    private fun linkField(now: Boolean, yours: Boolean): RefusedField {
        fun shown(linked: Boolean) = if (linked) "Linked" else "Not linked"
        return RefusedField("Link", shown(now), shown(yours), now != yours)
    }

    private fun tagField(now: List<String>, yours: List<String>): RefusedField {
        val (current, wanted) = tags(now) to tags(yours)
        return RefusedField("Tags", current.joinToString(", ").ifEmpty { "None" }, wanted.joinToString(", ").ifEmpty { "None" }, now.toSet() != yours.toSet(), EditPart.TAGS)
    }

    private fun dateField(label: String, now: String?, yours: String?, part: EditPart): RefusedField {
        val (current, wanted) = parseTemporalPoint(now) to parseTemporalPoint(yours)
        return RefusedField(label, shown(current, now), shown(wanted, yours), if (current == null && wanted == null) now != yours else current != wanted, part)
    }
}
