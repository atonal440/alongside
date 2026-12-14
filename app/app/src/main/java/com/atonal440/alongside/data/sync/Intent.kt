package com.atonal440.alongside.data.sync

import com.atonal440.alongside.data.Task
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
@Serializable
sealed interface Intent {
    /**
     * The id of the entity whose row, and the workspace's structural revision, the envelope is built from: a task's, or
     * a duty's for the intents whose [entity] is `duty`. (The name is kept: it is stored in queued commands.)
     */
    val taskId: String

    /** What kind of entity [taskId] names. */
    val entity: String get() = "task"

    /** Does this intent create [taskId]? A create has no base revision. */
    val creates: Boolean get() = false

    /** True when the server command requires a live structuralRevision guard (cannot skip /api/v2/entity). */
    val isStructural: Boolean get() = false

    /** Identities this intent writes, the first being the one its `base` guards. */
    val writes: List<String> get() = listOf(identity(entity, taskId))

    /** The task as the server leaves it after this intent, for the optimistic view. */
    fun apply(task: Task, at: String): Task = task

    fun describe(): String

    @Serializable @SerialName("task.create")
    data class Create(
        override val taskId: String,
        val title: String,
        val notes: String?,
        val taskType: String,
        val kickoffNote: String? = null,
        val projectId: String? = null,
        val dueDate: String? = null,
        val dueAllDay: Boolean? = null,
        val availableFrom: String? = null,
        val waitingOn: List<String> = emptyList(),
    ) : Intent {
        override val creates get() = true
        override val isStructural get() = true
        override val writes: List<String>
            get() = buildList {
                add(taskIdentity(taskId))
                waitingOn.distinct().forEach { add(identity("link", linkKey(it, taskId, "blocks"))) }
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
        val taskType: String,
        val projectId: String?,
        val catchUp: String,
        val rrule: String,
        val dtstart: String,
        val timezone: String?,
        val kickoffNote: String? = null,
    ) : Intent {
        override val entity get() = "duty"
        override val creates get() = true
        override val isStructural get() = true
        override fun describe() = "Repeat “$title”"
    }

    /**
     * Rewrites a series' template (`duty.content.set`): future occurrences only; the schedule, project and kickoff note
     * are kept as the server has them. [taskId] is the duty's id.
     */
    @Serializable @SerialName("duty.content")
    data class SetDutyContent(
        override val taskId: String,
        val title: String,
        val notes: String?,
        val taskType: String,
        val catchUp: String,
    ) : Intent {
        override val entity get() = "duty"
        override fun describe() = "Edit a repeat"
    }

    /** Pauses, resumes or ends a series (`duty.status.set`). [status] is `active`, `paused` or `ended`; ended is final. */
    @Serializable @SerialName("duty.status")
    data class SetDutyStatus(override val taskId: String, val status: String) : Intent {
        override val entity get() = "duty"
        override fun describe() = when (status) {
            "paused" -> "Pause a repeat"
            "ended" -> "End a repeat"
            else -> "Resume a repeat"
        }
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
    data class SetType(override val taskId: String, val taskType: String) : Intent {
        override fun apply(task: Task, at: String) = task.copy(task_type = taskType, updated_at = at)
        override fun describe() = "Change task type"
    }

    @Serializable @SerialName("task.project")
    data class SetProject(override val taskId: String, val projectId: String?) : Intent {
        override val isStructural get() = true
        override fun apply(task: Task, at: String) = task.copy(project_id = projectId, updated_at = at)
        override fun describe() = "Move task to a project"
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

    @Serializable @SerialName("link.add")
    data class AddLink(
        override val taskId: String,
        val fromId: String,
        val toId: String,
        val linkType: String,
    ) : Intent {
        override val isStructural get() = true
        val canonicalFrom get() = if (linkType == "related" && fromId > toId) toId else fromId
        val canonicalTo get() = if (linkType == "related" && fromId > toId) fromId else toId
        override val writes get() = listOf(identity("link", linkKey(canonicalFrom, canonicalTo, linkType)))
        override fun describe() = if (linkType == "related") "Link related tasks" else "Link tasks"
    }

    @Serializable @SerialName("link.remove")
    data class RemoveLink(
        override val taskId: String,
        val fromId: String,
        val toId: String,
        val linkType: String,
    ) : Intent {
        override val isStructural get() = true
        val canonicalFrom get() = if (linkType == "related" && fromId > toId) toId else fromId
        val canonicalTo get() = if (linkType == "related" && fromId > toId) fromId else toId
        override val writes get() = listOf(identity("link", linkKey(canonicalFrom, canonicalTo, linkType)))
        override fun describe() = if (linkType == "related") "Unlink related tasks" else "Unlink tasks"
    }

    /**
     * Legacy: queued by builds from before a create carried its waiting-on links ([Create.waitingOn]). New code never
     * writes it, but a stored queue or retained list may still hold one, and the whole sync state is set aside when
     * any op fails to decode, so it stays readable and sendable.
     */
    @Serializable @SerialName("link.block")
    data class Block(override val taskId: String, val blockerId: String) : Intent {
        override val isStructural get() = true
        override val writes get() = listOf(identity("link", linkKey(blockerId, taskId, "blocks")))
        override fun describe() = "Mark a task as waiting on another"
    }

    /**
     * Legacy: queued by builds from before [SetDates] and [Create.availableFrom]. Kept decodable and sendable for the
     * same reason as [Block]. The command replaces both dates, so the deadline is sent as the server holds it.
     */
    @Serializable @SerialName("task.availability")
    data class SetAvailableFrom(override val taskId: String, val date: String?, val timezone: String) : Intent {
        override fun apply(task: Task, at: String) = task.copy(
            available_from = date?.let { """{"kind":"date","date":"$it","timezone":"$timezone"}""" }, updated_at = at,
        )
        override fun describe() = "Change when a task opens"
    }

    /** [kind] is `none`, `someday` or `until`; deferring clears focus on the server, so it does here. */
    @Serializable @SerialName("task.defer")
    data class Defer(override val taskId: String, val kind: String, val until: String? = null) : Intent {
        override fun apply(task: Task, at: String) =
            task.copy(defer_kind = kind, defer_until = until.takeIf { kind == "until" }, focused_until = null, updated_at = at)
        override fun describe() = when (kind) {
            "none" -> "Wake a task"
            "someday" -> "Move a task to someday"
            else -> "Nap a task"
        }
    }

    /** Focusing clears a defer on the server; unfocusing ([focusedUntil] null) leaves it alone. */
    @Serializable @SerialName("task.focus")
    data class Focus(override val taskId: String, val focusedUntil: String?) : Intent {
        override fun apply(task: Task, at: String) = task.copy(
            focused_until = focusedUntil,
            defer_kind = if (focusedUntil != null) "none" else task.defer_kind,
            defer_until = if (focusedUntil != null) null else task.defer_until,
            updated_at = at,
        )
        override fun describe() = if (focusedUntil != null) "Focus a task" else "Unfocus a task"
    }

    @Serializable @SerialName("task.reopen")
    data class Reopen(override val taskId: String, val spawnedId: String? = null) : Intent {
        override fun apply(task: Task, at: String) = task.copy(status = "pending", updated_at = at)
        override fun describe() = "Reopen a task"
    }

    @Serializable @SerialName("task.complete")
    data class Complete(override val taskId: String, val successorId: String? = null) : Intent {
        override val isStructural get() = true
        override val writes get() = listOfNotNull(taskIdentity(taskId), successorId?.let(::taskIdentity))
        override fun apply(task: Task, at: String) =
            task.copy(status = "done", defer_kind = "none", defer_until = null, focused_until = null, updated_at = at)
        override fun describe() = "Complete a task"
    }

    @Serializable @SerialName("task.delete")
    data class Delete(override val taskId: String) : Intent {
        override val isStructural get() = true
        override fun describe() = "Delete a task"
    }
}

/** Does this intent touch [taskId] (as its target, or as a linked/successor task)? */
fun Intent.references(taskId: String): Boolean =
    this.taskId == taskId ||
        (this is Intent.Create && taskId in waitingOn) ||
        (this is Intent.Complete && successorId == taskId) ||
        (this is Intent.Block && blockerId == taskId) ||
        (this is Intent.AddLink && (fromId == taskId || toId == taskId)) ||
        (this is Intent.RemoveLink && (fromId == taskId || toId == taskId))

private val random = SecureRandom()
private const val ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

/** A prefixed id in the worker's shape (`t_…`, `c_…`: 5–64 of `[0-9A-Za-z_-]`). */
fun mintId(prefix: String, length: Int = 16): String =
    prefix + "_" + (1..length).map { ID_CHARS[random.nextInt(ID_CHARS.length)] }.joinToString("")
