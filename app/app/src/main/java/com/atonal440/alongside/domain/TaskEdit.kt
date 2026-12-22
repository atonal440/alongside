package com.atonal440.alongside.domain

import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.Intent
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit

enum class EditSection { Title, Project, Planning, Kickoff, Notes, SessionLog, Dates, Links }

data class TaskEditDraft(
    val title: String = "",
    val notes: String = "",
    val kickoffNote: String = "",
    val sessionLog: String = "",
    val plan: Boolean = false,
    val projectId: String? = null,
    val dueDate: LocalDate? = null,
    val dueTime: LocalTime? = null,
    val deadlineDate: LocalDate? = null,
    val deadlineTime: LocalTime? = null,
    val availableFromDate: LocalDate? = null,
    val availableFromTime: LocalTime? = null,
    val waitingOn: List<String> = emptyList(),
    val blocking: List<String> = emptyList(),
    val related: List<String> = emptyList(),
    val planning: PlanningDraft = PlanningDraft(),
) {
    val titleTooLong get() = title.trim().length > TaskLimits.TITLE_MAX
    val notesTooLong get() = notes.trim().length > TaskLimits.NOTES_MAX
    val kickoffTooLong get() = kickoffNote.trim().length > TaskLimits.KICKOFF_MAX
    val sessionLogTooLong get() = sessionLog.trim().length > TaskLimits.NOTES_MAX

    fun dateWindowError(zone: ZoneId = Clock.zone, now: Instant = Clock.now()): String? {
        if (availableFromDate == null || deadlineDate == null) return null
        val open = temporalPointFor(availableFromDate, availableFromTime, zone, now).openingBoundary()
        val close = temporalPointFor(deadlineDate, deadlineTime, zone, now).deadlineBoundary()
        return if (!open.isBefore(close)) "Opening date must be before the deadline." else null
    }

    fun hasChanges(initial: TaskEditDraft): Boolean =
        title.trim() != initial.title.trim() ||
            normalizedText(notes) != normalizedText(initial.notes) ||
            normalizedText(kickoffNote) != normalizedText(initial.kickoffNote) ||
            normalizedText(sessionLog) != normalizedText(initial.sessionLog) ||
            plan != initial.plan ||
            projectId != initial.projectId ||
            dueDate != initial.dueDate ||
            dueTime != initial.dueTime ||
            deadlineDate != initial.deadlineDate ||
            deadlineTime != initial.deadlineTime ||
            availableFromDate != initial.availableFromDate ||
            availableFromTime != initial.availableFromTime ||
            waitingOn.toSet() != initial.waitingOn.toSet() ||
            blocking.toSet() != initial.blocking.toSet() ||
            related.toSet() != initial.related.toSet() ||
            !planning.isSameAs(initial.planning)

    fun canSave(initial: TaskEditDraft, zone: ZoneId = Clock.zone, now: Instant = Clock.now()): Boolean =
        title.isNotBlank() &&
            !titleTooLong &&
            !notesTooLong &&
            !kickoffTooLong &&
            !sessionLogTooLong &&
            planning.isValid &&
            dateWindowError(zone, now) == null &&
            hasChanges(initial)

    companion object {
        fun from(task: Task, ws: Workspace, zone: ZoneId = Clock.zone): TaskEditDraft {
            val dueInstant = parseInstant(task.due_date)
            // All-day due dates are stored as noon UTC, so their calendar day is the UTC date, not the phone's.
            val dueDate = if (task.due_all_day != false) {
                dueInstant?.atZone(ZoneOffset.UTC)?.toLocalDate()
            } else {
                dueInstant?.atZone(zone)?.toLocalDate()
            }
            val dueTime = if (dueInstant != null && task.due_all_day == false) {
                dueInstant.atZone(zone).toLocalTime().truncatedTo(ChronoUnit.MINUTES)
            } else {
                null
            }
            val (deadlineDate, deadlineTime) = splitTemporalPoint(parseTemporalPoint(task.deadline), zone)
            val (availableFromDate, availableFromTime) = splitTemporalPoint(parseTemporalPoint(task.available_from), zone)

            return TaskEditDraft(
                title = task.title,
                notes = task.notes.orEmpty(),
                kickoffNote = task.kickoff_note.orEmpty(),
                sessionLog = task.session_log.orEmpty(),
                plan = task.isPlan,
                projectId = task.project_id,
                dueDate = dueDate,
                dueTime = dueTime,
                deadlineDate = deadlineDate,
                deadlineTime = deadlineTime,
                availableFromDate = availableFromDate,
                availableFromTime = availableFromTime,
                waitingOn = ws.blockersOf(task.id).map { it.id },
                blocking = ws.blockingFrom(task.id).map { it.id },
                related = ws.relatedTo(task.id).map { it.id },
                planning = PlanningDraft.from(task, ws),
            )
        }
    }
}

private fun normalizedText(value: String): String? = value.trim().takeIf { it.isNotEmpty() }

/**
 * Shows instants in the phone's [zone], because [buildEditIntents] rebuilds edited points in that same zone. Reading
 * them in the stored zone would shift the real moment whenever the user changed only the day.
 */
private fun splitTemporalPoint(point: TemporalPoint?, zone: ZoneId): Pair<LocalDate?, LocalTime?> = when (point) {
    is TemporalPoint.OnDate -> point.date to null
    is TemporalPoint.At -> {
        val local = point.at.atZone(zone)
        local.toLocalDate() to local.toLocalTime().truncatedTo(ChronoUnit.MINUTES)
    }
    null -> null to null
}

fun buildEditIntents(
    task: Task,
    initial: TaskEditDraft,
    draft: TaskEditDraft,
    zone: ZoneId = Clock.zone,
    now: Instant = Clock.now(),
    /** The workspace's links, to remove a `related` one in the direction it is stored. */
    links: List<com.atonal440.alongside.data.TaskLink> = emptyList(),
    /** The workspace's tags as they are now, to match names typed in the form. */
    tags: List<com.atonal440.alongside.data.Tag> = emptyList(),
): List<Intent> = buildList {
    val nextTitle = draft.title.trim()
    val titleChanged = nextTitle.isNotEmpty() && nextTitle != initial.title.trim()
    val nextNotes = normalizedText(draft.notes)
    val notesChanged = nextNotes != normalizedText(initial.notes)
    val nextKickoff = normalizedText(draft.kickoffNote)
    val kickoffChanged = nextKickoff != normalizedText(initial.kickoffNote)
    val nextSession = normalizedText(draft.sessionLog)
    val sessionChanged = nextSession != normalizedText(initial.sessionLog)

    if (titleChanged || notesChanged || kickoffChanged || sessionChanged) {
        add(
            Intent.SetContent(
                taskId = task.id,
                title = nextTitle.takeIf { titleChanged },
                setNotes = notesChanged,
                notes = nextNotes,
                setKickoffNote = kickoffChanged,
                kickoffNote = nextKickoff,
                setSessionLog = sessionChanged,
                sessionLog = nextSession,
            ),
        )
    }

    if (draft.plan != initial.plan) {
        add(Intent.SetType(task.id, if (draft.plan) com.atonal440.alongside.data.TaskType.PLAN else com.atonal440.alongside.data.TaskType.ACTION))
    }

    if (draft.projectId != initial.projectId) {
        add(Intent.SetProject(task.id, draft.projectId))
    }

    addAll(planningChanges(initial.planning, draft.planning, tags).taskIntents(task.id))

    if (draft.dueDate != initial.dueDate || draft.dueTime != initial.dueTime) {
        val due = draft.dueDate
        if (due == null) {
            add(Intent.SetDue(task.id, dueDate = null, dueAllDay = null))
        } else {
            val s = dueSchedule(due, draft.dueTime, zone)
            add(Intent.SetDue(task.id, dueDate = s.dueDate, dueAllDay = s.allDay))
        }
    }

    val availChanged = draft.availableFromDate != initial.availableFromDate || draft.availableFromTime != initial.availableFromTime
    val deadlineChanged = draft.deadlineDate != initial.deadlineDate || draft.deadlineTime != initial.deadlineTime
    if (availChanged || deadlineChanged) {
        val availableFrom = if (availChanged) {
            draft.availableFromDate?.let { temporalPointFor(it, draft.availableFromTime, zone, now).toWireJson() }
        } else {
            null
        }
        val deadline = if (deadlineChanged) {
            draft.deadlineDate?.let { temporalPointFor(it, draft.deadlineTime, zone, now).toWireJson() }
        } else {
            null
        }
        add(
            Intent.SetDates(
                taskId = task.id,
                setAvailableFrom = availChanged,
                availableFrom = availableFrom,
                setDeadline = deadlineChanged,
                deadline = deadline,
            ),
        )
    }

    val initialWaiting = initial.waitingOn.distinct().filter { it != task.id }.toSet()
    val nextWaiting = draft.waitingOn.distinct().filter { it != task.id }.toSet()
    for (other in initialWaiting - nextWaiting) {
        add(Intent.RemoveLink(task.id, fromId = other, toId = task.id, linkType = com.atonal440.alongside.data.LinkType.BLOCKS))
    }

    val initialBlocking = initial.blocking.distinct().filter { it != task.id }.toSet()
    val nextBlocking = draft.blocking.distinct().filter { it != task.id }.toSet()
    for (other in initialBlocking - nextBlocking) {
        add(Intent.RemoveLink(task.id, fromId = task.id, toId = other, linkType = com.atonal440.alongside.data.LinkType.BLOCKS))
    }

    val initialRelated = initial.related.distinct().filter { it != task.id }.toSet()
    val nextRelated = draft.related.distinct().filter { it != task.id }.toSet()
    for (other in initialRelated - nextRelated) {
        val related = com.atonal440.alongside.data.LinkType.RELATED
        val stored = links.find { it.link_type == related && setOf(it.from_task_id, it.to_task_id) == setOf(task.id, other) }
        add(Intent.RemoveLink(task.id, stored?.from_task_id ?: minOf(task.id, other), stored?.to_task_id ?: maxOf(task.id, other), related))
    }

    for (other in nextWaiting - initialWaiting) {
        add(Intent.AddLink(task.id, fromId = other, toId = task.id, linkType = com.atonal440.alongside.data.LinkType.BLOCKS))
    }
    for (other in nextBlocking - initialBlocking) {
        add(Intent.AddLink(task.id, fromId = task.id, toId = other, linkType = com.atonal440.alongside.data.LinkType.BLOCKS))
    }
    for (other in nextRelated - initialRelated) {
        add(Intent.AddLink(task.id, fromId = task.id, toId = other, linkType = com.atonal440.alongside.data.LinkType.RELATED))
    }
}

/** Which list a link candidate would join in the edit screen. */
enum class LinkKind { WaitingOn, Blocks, Related }

/**
 * Whether [from] reaches [to] through blocks links, using the saved graph with the draft's edits to [taskId]'s own
 * links applied: its outgoing edges are the draft's blocking list and its incoming edges the draft's waiting-on list.
 */
private fun blocksReach(ws: Workspace, taskId: String, draft: TaskEditDraft, from: String, to: String): Boolean {
    fun successors(id: String): Set<String> {
        if (id == taskId) return draft.blocking.toSet()
        val saved = ws.blockingFrom(id).map { it.id }.filter { it != taskId }
        return if (id in draft.waitingOn) (saved + taskId).toSet() else saved.toSet()
    }
    val seen = mutableSetOf(from)
    val queue = ArrayDeque(listOf(from))
    while (queue.isNotEmpty()) {
        for (next in successors(queue.removeFirst())) {
            if (next == to) return true
            if (seen.add(next)) queue.addLast(next)
        }
    }
    return false
}

/**
 * True when adding [candidateId] to [kind] would contradict the draft or close a loop of blocks links, which the
 * worker would refuse at sync. A task can't wait on and block the same task, nor wait on something it already blocks
 * (directly or through other tasks).
 */
fun linkCandidateConflicts(ws: Workspace, taskId: String, draft: TaskEditDraft, kind: LinkKind, candidateId: String): Boolean =
    when (kind) {
        LinkKind.WaitingOn -> candidateId in draft.blocking || blocksReach(ws, taskId, draft, taskId, candidateId)
        LinkKind.Blocks -> candidateId in draft.waitingOn || blocksReach(ws, taskId, draft, candidateId, taskId)
        LinkKind.Related -> false
    }
