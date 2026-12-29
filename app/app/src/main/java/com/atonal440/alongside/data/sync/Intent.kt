package com.atonal440.alongside.data.sync

import com.atonal440.alongside.data.DeferKind
import com.atonal440.alongside.data.DutyCatchUp
import com.atonal440.alongside.data.DutyStatus
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.data.LinkType
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.ProjectStatus
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.TaskType
import com.atonal440.alongside.data.writeTagIds
import com.atonal440.alongside.domain.QueryTags
import com.atonal440.alongside.domain.TaskQuery
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.security.SecureRandom

/**
 * What a queued command means, independent of when it is sent. Each intent maps to exactly one
 * server command (`shared/wire/commands.ts`); the envelope is built at send time from the server's
 * current row and structural revision ([buildEnvelope]). Like the PWA's intents, each writes one
 * identity, so a multi-field change is several independently guarded, independently reviewable
 * commands. The kinds mirror `pwa/src/sync/intent.ts`; the app adds the rest (content, type,
 * links) as it grows the screens that make them.
 */
/** A row a command changes besides the one it names, at the revision this phone expects it to have by then. */
@Serializable
data class AffectedRow(val entity: String, val id: String, val expectedRevision: Long) {
    val identity: String get() = identity(entity, id)
}

@Serializable
sealed interface Intent {
    /**
     * The id of the entity whose row, and the workspace's structural revision, the envelope is built from: a task's
     * unless [entity] says otherwise. (The name is kept: it is stored in queued commands.)
     */
    val taskId: String

    /** What kind of entity [taskId] names. */
    val entity: String get() = "task"

    /** Does this intent create [taskId]? A create has no base revision. */
    val creates: Boolean get() = false

    /** The identity this intent brings into being, if any. */
    val created: String? get() = if (creates) writes[0] else null

    /** True when the server command requires a live structuralRevision guard (cannot skip /api/v2/entity). */
    val isStructural: Boolean get() = false

    /** Identities this intent writes, the first being the one its `base` guards. */
    val writes: List<String> get() = listOf(identity(entity, taskId))

    /** Tags this intent puts on something. */
    val tagsUsed: List<String> get() = emptyList()

    /** The project and the parent task or project this names, whose current revisions the command carries. */
    val projectRef: String? get() = null
    val parentRef: String? get() = null

    /** Identities that must exist for this intent to make sense: what it writes, plus what it names and the tags it puts on. */
    val needs: List<String>
        get() = writes + listOfNotNull(
            identity(entity, taskId),
            projectRef?.let { identity("project", it) },
            parentRef?.let { identity(if (entity == "project") "project" else "task", it) },
        ) + tagsUsed.map { identity("tag", it) }

    /**
     * Identities whose refusal must hold this intent back, besides those it writes: the sibling whose place it counts on.
     * Kept apart from [writes] because it does not advance that one's revision.
     */
    val follows: List<String> get() = emptyList()

    /** The task as the server leaves it after this intent, for the optimistic view. */
    fun apply(task: Task, at: String): Task = task

    fun describe(): String

    @Serializable @SerialName("task.create")
    data class Create(
        override val taskId: String,
        val title: String,
        val notes: String?,
        val taskType: TaskType,
        val kickoffNote: String? = null,
        val projectId: String? = null,
        val dueDate: String? = null,
        val dueAllDay: Boolean? = null,
        val availableFrom: String? = null,
        val waitingOn: List<String> = emptyList(),
        /** Makes it a step, in its parent's project; [projectId] is then ignored. */
        val parentId: String? = null,
        val position: Double? = null,
    ) : Intent {
        override val creates get() = true
        override val projectRef get() = projectId.takeIf { parentId == null }
        override val parentRef get() = parentId
        override val needs get() = super.needs + waitingOn.map(::taskIdentity)
        override val isStructural get() = true
        override val writes: List<String>
            get() = buildList {
                add(taskIdentity(taskId))
                waitingOn.distinct().forEach { add(identity("link", linkKey(it, taskId, LinkType.BLOCKS))) }
            }
        override fun describe() = "Create “$title”"
    }

    /**
     * Starts a repeating series (`duty.create`). [taskId] is the new duty's id. [dtstart] is the first occurrence (the
     * series anchor) and [timezone] null for an all-day series, which the worker anchors at noon UTC.
     */
    @Serializable @SerialName("duty.create")
    data class CreateDuty(
        override val taskId: String,
        val title: String,
        val notes: String?,
        val taskType: TaskType,
        val projectId: String?,
        val catchUp: DutyCatchUp,
        val rrule: String,
        val dtstart: String,
        val timezone: String?,
        val kickoffNote: String? = null,
        val priority: Priority? = null,
        val setEstimate: Boolean = false,
        val estimateMinutes: Int? = null,
        val tagIds: List<String>? = null,
        /** Null keeps what the server has, or for a new series means none. */
        val steps: List<DutyStep>? = null,
        val leadDays: Int? = null,
    ) : Intent {
        override val entity get() = "duty"
        override val tagsUsed get() = tagIds.orEmpty()
        override val creates get() = true
        override val projectRef get() = projectId
        override val isStructural get() = true
        override fun describe() = "Repeat “$title”"
    }

    /**
     * Rewrites a series' template (`duty.content.set`): future occurrences only; the schedule, project and kickoff note
     * are kept as the server has them, and so are the priority, estimate, tags and steps when they are left out. [taskId] is
     * the duty's id.
     */
    @Serializable @SerialName("duty.content")
    data class SetDutyContent(
        override val taskId: String,
        val title: String,
        val notes: String?,
        val taskType: TaskType,
        val catchUp: DutyCatchUp,
        val priority: Priority? = null,
        val setEstimate: Boolean = false,
        val estimateMinutes: Int? = null,
        val tagIds: List<String>? = null,
        /** Null keeps what the server has, or for a new series means none. */
        val steps: List<DutyStep>? = null,
        val leadDays: Int? = null,
    ) : Intent {
        override val entity get() = "duty"
        override val tagsUsed get() = tagIds.orEmpty()
        override fun describe() = "Edit a repeat"
    }

    /** Pauses, resumes or ends a series (`duty.status.set`). [status] is `active`, `paused` or `ended`; ended is final. */
    @Serializable @SerialName("duty.status")
    data class SetDutyStatus(override val taskId: String, val status: DutyStatus) : Intent {
        override val entity get() = "duty"
        override fun describe() = when (status) {
            DutyStatus.PAUSED -> "Pause a repeat"
            DutyStatus.ENDED -> "End a repeat"
            DutyStatus.ACTIVE -> "Resume a repeat"
        }
    }

    /**
     * Skips a series ahead, or takes a skip back (`duty.next.set`): its next occurrence becomes the first at or after
     * [notBefore]. The phone can't work out a series' dates, so [next] is what should come out of it when that is known,
     * and null while only the server can tell.
     */
    @Serializable @SerialName("duty.next")
    data class SetDutyNext(override val taskId: String, val notBefore: String, val next: String? = null) : Intent {
        override val entity get() = "duty"
        override fun describe() = "Change when a repeat is next"
    }

    /** Makes the task of a series' next occurrence now (`duty.occurrence.start`). [taskId] is the duty's id, [madeId] the new task's; [next] is as in [SetDutyNext], and [ends] says this was the last one, which the phone can't tell. */
    @Serializable @SerialName("duty.start")
    data class StartDuty(override val taskId: String, val madeId: String, val occurrenceAt: String, val next: String? = null, val ends: Boolean = false) : Intent {
        override val entity get() = "duty"
        override val created get() = taskIdentity(madeId)
        override val writes get() = listOf(identity(entity, taskId), taskIdentity(madeId))
        override fun describe() = "Do a repeat early"
    }

    @Serializable @SerialName("task.content")
    data class SetContent(
        override val taskId: String,
        val title: String? = null,
        val setNotes: Boolean = false,
        val notes: String? = null,
        val setKickoffNote: Boolean = false,
        val kickoffNote: String? = null,
        val setSessionLog: Boolean = false,
        val sessionLog: String? = null,
    ) : Intent {
        override fun apply(task: Task, at: String) = task.copy(
            title = title ?: task.title,
            notes = if (setNotes) notes else task.notes,
            kickoff_note = if (setKickoffNote) kickoffNote else task.kickoff_note,
            session_log = if (setSessionLog) sessionLog else task.session_log,
            updated_at = at,
        )

        override fun describe(): String {
            val fields = buildList {
                if (title != null) add("title")
                if (setNotes) add("notes")
                if (setKickoffNote) add("kickoff note")
                if (setSessionLog) add("carry-forward note")
            }
            return if (fields.isEmpty()) "Edit task" else "Edit task ${fields.joinToString(", ")}"
        }
    }

    @Serializable @SerialName("task.type")
    data class SetType(override val taskId: String, val taskType: TaskType) : Intent {
        override fun apply(task: Task, at: String) = task.copy(task_type = taskType, updated_at = at)
        override fun describe() = "Change task type"
    }

    @Serializable @SerialName("task.priority")
    data class SetPriority(override val taskId: String, val priority: Priority) : Intent {
        override fun apply(task: Task, at: String) = task.copy(priority = priority, updated_at = task.annotatedAt(at))
        override fun describe() = "Change a task’s priority"
    }

    @Serializable @SerialName("task.estimate")
    data class SetEstimate(override val taskId: String, val estimateMinutes: Int?) : Intent {
        override fun apply(task: Task, at: String) = task.copy(estimate_minutes = estimateMinutes, updated_at = task.annotatedAt(at))
        override fun describe() = "Change a task’s estimate"
    }

    /** Tags put on and taken off. The command replaces the whole list, which is built from the row at send time. */
    @Serializable @SerialName("task.tags")
    data class SetTags(override val taskId: String, val add: List<String>, val remove: List<String> = emptyList()) : Intent {
        override val tagsUsed get() = add
        override fun apply(task: Task, at: String) = task.copy(tag_ids = writeTagIds(task.tagIds - remove.toSet() + add), updated_at = task.annotatedAt(at))
        override fun describe() = "Change a task’s tags"
    }

    @Serializable @SerialName("tag.create")
    data class CreateTag(override val taskId: String, val title: String) : Intent {
        override val entity get() = "tag"
        override val creates get() = true
        override val isStructural get() = true
        override fun describe() = "Create tag “$title”"
    }

    /** Renames a tag (`tag.content.set`); its position is kept as the server has it. */
    @Serializable @SerialName("tag.title")
    data class RenameTag(override val taskId: String, val title: String) : Intent {
        override val entity get() = "tag"
        override fun describe() = "Rename a tag to “$title”"
    }

    /**
     * Deletes a tag, which also takes it off every task and duty that carries it. [affected] lists those with the
     * revision each is expected at; the engine fills it in when it queues this, because the deletion advances them all.
     */
    @Serializable @SerialName("tag.delete")
    data class DeleteTag(override val taskId: String, val affected: List<AffectedRow> = emptyList()) : Intent {
        override val entity get() = "tag"
        override val isStructural get() = true
        override val writes get() = listOf(identity("tag", taskId)) + affected.map { identity(it.entity, it.id) }
        override fun describe() = "Delete a tag"
    }

    /** Saves a filter (`filter.set`). */
    @Serializable @SerialName("filter.create")
    data class CreateFilter(override val taskId: String, val title: String, val position: Double?, val query: TaskQuery) : Intent {
        override val entity get() = "filter"
        override val creates get() = true
        override fun describe() = "Save filter “$title”"
    }

    /** Renames, moves or rewrites a saved filter. What is null is kept as the server has it. [after] is as for [SetParent]. */
    @Serializable @SerialName("filter.edit")
    data class EditFilter(
        override val taskId: String, val title: String? = null, val position: Double? = null, val query: TaskQuery? = null, val after: String? = null,
    ) : Intent {
        override val entity get() = "filter"
        override val follows get() = listOfNotNull(after?.let { identity("filter", it) })
        override fun describe() = when {
            title != null -> "Rename a saved filter to “$title”"
            query != null -> "Change a saved filter"
            else -> "Move a saved filter"
        }
    }

    @Serializable @SerialName("filter.delete")
    data class DeleteFilter(override val taskId: String) : Intent {
        override val entity get() = "filter"
        override fun describe() = "Delete a saved filter"
    }

    /** Moves a task, with all its steps, to another project or out of one. [affected] is filled in when it is queued ([withAffected]). */
    @Serializable @SerialName("task.project")
    data class SetProject(override val taskId: String, val projectId: String?, val affected: List<AffectedRow> = emptyList()) : Intent {
        override val isStructural get() = true
        override val writes get() = listOf(taskIdentity(taskId)) + affected.map { it.identity }
        override val projectRef get() = projectId
        override fun apply(task: Task, at: String) = task.copy(project_id = projectId, updated_at = at)
        override fun describe() = if (projectId == null) "Take a task out of its project" else "Move task to a project"
    }

    /**
     * Makes a task a step of another, reorders it there, or makes it top level again. [after] names the sibling numbered
     * just before it in the same move: if that write is refused, this one would put the step in the wrong place.
     */
    @Serializable @SerialName("task.parent")
    data class SetParent(override val taskId: String, val parentId: String?, val position: Double?, val after: String? = null) : Intent {
        override val follows get() = listOfNotNull(after?.let(::taskIdentity))
        override val isStructural get() = true
        override val parentRef get() = parentId
        override fun apply(task: Task, at: String) = task.copy(parent_id = parentId, position = position.takeIf { parentId != null }, updated_at = at)
        override fun describe() = if (parentId == null) "Make a step its own task" else "Move a step"
    }

    /** [taskId] is the project's id here and in the other `project.*` intents. */
    @Serializable @SerialName("project.create")
    data class CreateProject(override val taskId: String, val title: String, val parentId: String? = null, val position: Double? = null) : Intent {
        override val entity get() = "project"
        override val creates get() = true
        override val isStructural get() = true
        override val parentRef get() = parentId
        override fun describe() = "Create project “$title”"
    }

    @Serializable @SerialName("project.title")
    data class RenameProject(override val taskId: String, val title: String) : Intent {
        override val entity get() = "project"
        override fun describe() = "Rename a project to “$title”"
    }

    /** Moves a project, with what is under it, or reorders it among its siblings. [after] is as for [SetParent]. */
    @Serializable @SerialName("project.parent")
    data class SetProjectParent(override val taskId: String, val parentId: String?, val position: Double?, val after: String? = null) : Intent {
        override val follows get() = listOfNotNull(after?.let { identity("project", it) })
        override val entity get() = "project"
        override val isStructural get() = true
        override val parentRef get() = parentId
        override fun describe() = "Move a project"
    }

    @Serializable @SerialName("project.status")
    data class SetProjectStatus(override val taskId: String, val status: ProjectStatus) : Intent {
        override val entity get() = "project"
        override fun describe() = if (status == ProjectStatus.ARCHIVED) "Archive a project" else "Reopen a project"
    }

    /** Deletes a project; its tasks and routines are kept, with no project. [affected] is filled in when it is queued. */
    @Serializable @SerialName("project.delete")
    data class DeleteProject(override val taskId: String, val affected: List<AffectedRow> = emptyList()) : Intent {
        override val entity get() = "project"
        override val isStructural get() = true
        override val writes get() = listOf(identity(entity, taskId)) + affected.map { it.identity }
        override fun describe() = "Delete a project"
    }

    /** Sets or clears the due date (the soft target). Repeating work is a duty, so this never touches a repeat rule. */
    @Serializable @SerialName("task.schedule")
    data class SetDue(override val taskId: String, val dueDate: String?, val dueAllDay: Boolean?) : Intent {
        override fun apply(task: Task, at: String) = task.copy(due_date = dueDate, due_all_day = dueAllDay, updated_at = at)
        override fun describe() = if (dueDate == null) "Clear due date" else "Change due date"
    }

    /**
     * Replaces availability and/or deadline (`task.dates.set`), carrying untouched fields from the server row.
     */
    @Serializable @SerialName("task.dates")
    data class SetDates(
        override val taskId: String,
        val setAvailableFrom: Boolean = false,
        val availableFrom: String? = null,
        val setDeadline: Boolean = false,
        val deadline: String? = null,
    ) : Intent {
        override fun apply(task: Task, at: String) = task.copy(
            available_from = if (setAvailableFrom) availableFrom else task.available_from,
            deadline = if (setDeadline) deadline else task.deadline,
            updated_at = at,
        )

        override fun describe() = when {
            setAvailableFrom && setDeadline -> "Change task dates"
            setDeadline -> "Change deadline"
            else -> "Change opening date"
        }
    }

    /** Adds a link. A `related` link has no direction, so the worker takes it only with its ids in ascending order. */
    @Serializable @SerialName("link.add")
    data class AddLink(
        override val taskId: String,
        val fromId: String,
        val toId: String,
        val linkType: LinkType,
    ) : Intent {
        override val isStructural get() = true
        val canonicalFrom get() = if (linkType == LinkType.RELATED && fromId > toId) toId else fromId
        val canonicalTo get() = if (linkType == LinkType.RELATED && fromId > toId) fromId else toId
        override val writes get() = listOf(identity("link", linkKey(canonicalFrom, canonicalTo, linkType)))
        override val needs get() = super.needs + taskIdentity(fromId) + taskIdentity(toId)
        override fun describe() = if (linkType == LinkType.RELATED) "Link related tasks" else "Link tasks"
    }

    /**
     * Removes the link stored from [fromId] to [toId]. The ends are taken as given: a `related` link from before
     * the worker required ascending ids may be stored the other way round, and only its own identity removes it.
     */
    @Serializable @SerialName("link.remove")
    data class RemoveLink(
        override val taskId: String,
        val fromId: String,
        val toId: String,
        val linkType: LinkType,
    ) : Intent {
        override val isStructural get() = true
        override val writes get() = listOf(identity("link", linkKey(fromId, toId, linkType)))
        override val needs get() = super.needs + taskIdentity(fromId) + taskIdentity(toId)
        override fun describe() = if (linkType == LinkType.RELATED) "Unlink related tasks" else "Unlink tasks"
    }

    /** Deferring clears focus on the server, so it does here; clearing a defer leaves focus alone. */
    @Serializable @SerialName("task.defer")
    data class Defer(override val taskId: String, val kind: DeferKind, val until: String? = null) : Intent {
        override fun apply(task: Task, at: String) =
            task.copy(defer_kind = kind, defer_until = until.takeIf { kind == DeferKind.UNTIL }, focused_until = if (kind == DeferKind.NONE) task.focused_until else null, updated_at = at)
        override fun describe() = when (kind) {
            DeferKind.NONE -> "Wake a task"
            DeferKind.SOMEDAY -> "Move a task to someday"
            DeferKind.UNTIL -> "Nap a task"
        }
    }

    /** Focusing clears a defer on the server; unfocusing ([focusedUntil] null) leaves it alone. */
    @Serializable @SerialName("task.focus")
    data class Focus(override val taskId: String, val focusedUntil: String?) : Intent {
        override fun apply(task: Task, at: String) = task.copy(
            focused_until = focusedUntil,
            defer_kind = if (focusedUntil != null) DeferKind.NONE else task.defer_kind,
            defer_until = if (focusedUntil != null) null else task.defer_until,
            updated_at = at,
        )
        override fun describe() = if (focusedUntil != null) "Focus a task" else "Unfocus a task"
    }

    @Serializable @SerialName("task.reopen")
    data class Reopen(override val taskId: String, val spawnedId: String? = null) : Intent {
        override fun apply(task: Task, at: String) =
            task.copy(status = TaskStatus.PENDING, defer_kind = DeferKind.NONE, defer_until = null, focused_until = null, updated_at = at)
        override fun describe() = "Reopen a task"
    }

    @Serializable @SerialName("task.complete")
    data class Complete(override val taskId: String, val successorId: String? = null) : Intent {
        override val isStructural get() = true
        override val writes get() = listOfNotNull(taskIdentity(taskId), successorId?.let(::taskIdentity))
        override fun apply(task: Task, at: String) =
            task.copy(status = TaskStatus.DONE, defer_kind = DeferKind.NONE, defer_until = null, focused_until = null, updated_at = at)
        override fun describe() = "Complete a task"
    }

    @Serializable @SerialName("task.delete")
    data class Delete(override val taskId: String) : Intent {
        override val isStructural get() = true
        override fun describe() = "Delete a task"
    }
}

/** `updated_at` after an edit that only annotates a task: it is read as when a finished task was finished, so there it stays. */
private fun Task.annotatedAt(at: String) = if (isDone) updated_at else at

/**
 * The same change with one tag's id in place of another's, for a tag that turned out to exist already, or without the
 * tag when [to] is null, except in a saved filter: that would find more without it, so it goes on naming what is gone. A rename or deletion keeps its id: it was meant for this phone's new tag, not for the other
 * device's, so it is refused and shown for review.
 */
fun Intent.withTagReplaced(from: String, to: String?): Intent {
    fun List<String>.swap() = mapNotNull { if (it == from) to else it }.distinct()
    fun TaskQuery.swapped() = if (to == null) this else copy(tags = tags?.run { QueryTags(any?.swap(), all?.swap(), none?.swap()) })
    return when (this) {
        is Intent.CreateFilter -> copy(query = query.swapped())
        is Intent.EditFilter -> copy(query = query?.swapped())
        is Intent.SetTags -> copy(add = add.swap(), remove = remove.swap())
        is Intent.CreateDuty -> copy(tagIds = tagIds?.swap())
        is Intent.SetDutyContent -> copy(tagIds = tagIds?.swap())
        else -> this
    }
}

/**
 * The commands in [later] that must be held back now that [refused] was, in order. A command is held when it writes
 * something the refused one (or one held already) wrote, because its revision guard counted on that write, when it
 * [follows][Intent.follows] such a write, or when it needs something that one would have created.
 */
fun heldBehind(refused: Intent, later: List<QueuedOp>): List<QueuedOp> {
    val written = HashSet<String>()
    val created = HashSet<String>()
    fun lost(intent: Intent) {
        written += intent.writes
        intent.created?.let(created::add)
    }
    lost(refused)
    return later.filter { op ->
        // An undo deletes the successor before reopening; without that, both occurrences would be pending.
        val undo = refused is Intent.Delete && (op.intent as? Intent.Reopen)?.spawnedId == refused.taskId
        val held = undo || (op.intent.writes + op.intent.follows).any { it in written } || op.intent.needs.any { it in created }
        if (held) lost(op.intent)
        held
    }
}

private val random = SecureRandom()
private const val ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

/** A prefixed id in the worker's shape (`t_…`, `c_…`: 5–64 of `[0-9A-Za-z_-]`). */
fun mintId(prefix: String, length: Int = 16): String =
    prefix + "_" + (1..length).map { ID_CHARS[random.nextInt(ID_CHARS.length)] }.joinToString("")
