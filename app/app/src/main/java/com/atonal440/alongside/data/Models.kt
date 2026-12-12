package com.atonal440.alongside.data

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

/**
 * Wire shapes for the worker's REST API (docs/api.md). Field names match the
 * D1 columns in shared/schema.ts so rows round-trip without mapping.
 */
@Serializable
data class Task(
    val id: String,
    val title: String,
    val notes: String? = null,
    val status: String = "pending",
    val due_date: String? = null,
    @Serializable(with = LenientBooleanSerializer::class)
    val due_all_day: Boolean? = null,
    val recurrence: String? = null,
    val available_from: String? = null,
    val deadline: String? = null,
    val task_type: String = "action",
    val project_id: String? = null,
    val kickoff_note: String? = null,
    val session_log: String? = null,
    val defer_until: String? = null,
    val defer_kind: String = "none",
    val focused_until: String? = null,
    val duty_id: String? = null,
    val parent_id: String? = null,
    @Serializable(with = LenientDoubleSerializer::class)
    val position: Double? = null,
    val created_at: String = "",
    val updated_at: String = "",
) {
    val isDone get() = status == "done"
    val isPlan get() = task_type == "plan"
}

@Serializable
data class Project(
    val id: String,
    val title: String,
    val notes: String? = null,
    val kickoff_note: String? = null,
    val status: String = "active",
    val created_at: String = "",
    val updated_at: String = "",
) {
    val isActive get() = status == "active"
}

/**
 * A recurring series (`DutyRowSchema` in shared/wire/rows.ts). [rrule], [dtstart] and [timezone] are its calendar and never
 * change after creation. The worker turns an occurrence into a task only once it is due, so a series can exist with no task yet.
 */
@Serializable
data class Duty(
    val id: String,
    val title: String,
    val notes: String? = null,
    val kickoff_note: String? = null,
    val task_type: String = "action",
    val project_id: String? = null,
    val rrule: String,
    val dtstart: String,
    val timezone: String? = null,
    val status: String = "active",
    val catch_up: String = "next",
    val last_spawned_at: String? = null,
    val next_occurrence_at: String? = null,
    val created_at: String = "",
    val updated_at: String = "",
) {
    /** The worker's test for an all-day occurrence (`allDay` in ops/duty.ts): no zone and noon UTC. Other occurrences of a zoneless series are timed. */
    val isAllDay get() = timezone == null && (next_occurrence_at ?: dtstart).endsWith("T12:00:00Z")
    val isEnded get() = status == "ended"
    val isPaused get() = status == "paused"
}

@Serializable
data class TaskLink(
    val from_task_id: String,
    val to_task_id: String,
    val link_type: String,
)

/**
 * Capture limits from `ProjectCreateValuesSchema` in shared/wire/commands.ts (which task creation
 * shares). Checked in the form so an over-long capture is corrected there, not refused later.
 * Lengths are UTF-16 units on both sides (Kotlin `String.length`, JS `string.length`).
 */
object TaskLimits {
    const val TITLE_MAX = 200
    const val NOTES_MAX = 10_000
    const val KICKOFF_MAX = 2_000
}

/** Everything the app shows, as last read from the worker (or the sample set). */
@Serializable
data class Workspace(
    val tasks: List<Task> = emptyList(),
    val projects: List<Project> = emptyList(),
    val links: List<TaskLink> = emptyList(),
    val syncedAtMillis: Long? = null,
    val duties: List<Duty> = emptyList(),
) {
    // Indices keep the first row for a repeated id, as the old firstOrNull lookups did. They stay out of the primary constructor so serialization, equals, hashCode and copy stay unchanged.
    private val tasksById: Map<String, Task> by lazy { tasks.asReversed().associateBy { it.id } }
    private val projectsById: Map<String, Project> by lazy { projects.asReversed().associateBy { it.id } }
    private val dutiesById: Map<String, Duty> by lazy { duties.asReversed().associateBy { it.id } }
    private val childrenByParent: Map<String, List<Task>> by lazy {
        tasks.asSequence()
            .filter { it.parent_id != null }
            .groupBy { it.parent_id!! }
            .mapValues { (_, list) ->
                list.sortedWith(compareBy<Task, Double?>(nullsLast()) { it.position }.thenBy { it.created_at })
            }
    }
    private val blockersByTarget: Map<String, List<String>> by lazy {
        links.asSequence()
            .filter { it.link_type == "blocks" }
            .groupBy({ it.to_task_id }, { it.from_task_id })
            .mapValues { (_, ids) -> ids.distinct() }
    }
    private val blockingBySource: Map<String, List<String>> by lazy {
        links.asSequence()
            .filter { it.link_type == "blocks" }
            .groupBy({ it.from_task_id }, { it.to_task_id })
            .mapValues { (_, ids) -> ids.distinct() }
    }
    private val relatedByTask: Map<String, List<String>> by lazy {
        val grouped = LinkedHashMap<String, MutableList<String>>()
        for (link in links) {
            if (link.link_type != "related") continue
            grouped.getOrPut(link.from_task_id) { mutableListOf() }.add(link.to_task_id)
            grouped.getOrPut(link.to_task_id) { mutableListOf() }.add(link.from_task_id)
        }
        grouped.mapValues { (_, ids) -> ids.distinct() }
    }

    fun task(id: String): Task? = tasksById[id]
    fun duty(id: String?): Duty? = id?.let { dutiesById[it] }
    fun project(id: String?): Project? = id?.let { projectsById[it] }
    fun children(parentId: String): List<Task> = childrenByParent[parentId].orEmpty()
    fun blockersOf(taskId: String): List<Task> = blockersByTarget[taskId].orEmpty().mapNotNull(::task)
    fun blockingFrom(taskId: String): List<Task> = blockingBySource[taskId].orEmpty().mapNotNull(::task)
    fun relatedTo(taskId: String): List<Task> = relatedByTask[taskId].orEmpty().mapNotNull(::task)

    /** True when all workspace entities match, ignoring metadata such as [syncedAtMillis]. */
    fun sameContentAs(other: Workspace): Boolean =
        tasks == other.tasks && projects == other.projects && links == other.links && duties == other.duties

    fun replace(task: Task) = copy(tasks = tasks.map { if (it.id == task.id) task else it })
    fun upsert(task: Task) = if (task(task.id) != null) replace(task) else copy(tasks = tasks + task)
    fun remove(id: String) = copy(tasks = tasks.filterNot { it.id == id })
}

/** due_all_day is a boolean column, but older D1 reads can surface it as 0/1. */
object LenientBooleanSerializer : KSerializer<Boolean?> {
    override val descriptor = PrimitiveSerialDescriptor("LenientBoolean", PrimitiveKind.BOOLEAN)

    override fun deserialize(decoder: Decoder): Boolean? {
        val element = (decoder as? JsonDecoder)?.decodeJsonElement() ?: return decoder.decodeBoolean()
        if (element is JsonNull) return null
        val primitive = element as? JsonPrimitive ?: return null
        return primitive.booleanOrNull ?: primitive.intOrNull?.let { it != 0 }
    }

    @OptIn(ExperimentalSerializationApi::class)
    override fun serialize(encoder: Encoder, value: Boolean?) {
        if (value == null) encoder.encodeNull() else encoder.encodeBoolean(value)
    }
}

/**
 * `position` is a sort hint, not worth failing a whole sync over: anything that isn't a number
 * reads as unpositioned. (A local database missing the column returns the literal string
 * "position", because SQLite treats an unknown double-quoted identifier as a string.)
 */
object LenientDoubleSerializer : KSerializer<Double?> {
    override val descriptor = PrimitiveSerialDescriptor("LenientDouble", PrimitiveKind.DOUBLE)

    override fun deserialize(decoder: Decoder): Double? {
        val element = (decoder as? JsonDecoder)?.decodeJsonElement() ?: return decoder.decodeDouble()
        val primitive = element as? JsonPrimitive ?: return null
        if (primitive is JsonNull || primitive.isString) return null
        return primitive.doubleOrNull?.takeIf { it.isFinite() }
    }

    @OptIn(ExperimentalSerializationApi::class)
    override fun serialize(encoder: Encoder, value: Double?) {
        if (value == null) encoder.encodeNull() else encoder.encodeDouble(value)
    }
}
