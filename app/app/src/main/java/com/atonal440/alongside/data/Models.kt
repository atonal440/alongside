package com.atonal440.alongside.data

import androidx.compose.runtime.Immutable
import com.atonal440.alongside.data.sync.subtreeIds
import com.atonal440.alongside.domain.tagOrder
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive

@Serializable
enum class TaskStatus(val wireValue: String) {
    @SerialName("pending") PENDING("pending"),
    @SerialName("done") DONE("done"),
}

@Serializable
enum class TaskType(val wireValue: String) {
    @SerialName("action") ACTION("action"),
    @SerialName("plan") PLAN("plan"),
}

@Serializable
enum class DeferKind(val wireValue: String) {
    @SerialName("none") NONE("none"),
    @SerialName("until") UNTIL("until"),
    @SerialName("someday") SOMEDAY("someday"),
}

@Serializable
enum class ProjectStatus(val wireValue: String) {
    @SerialName("active") ACTIVE("active"),
    @SerialName("archived") ARCHIVED("archived"),
}

@Serializable
enum class Priority(val wireValue: String) {
    @SerialName("none") NONE("none"),
    @SerialName("low") LOW("low"),
    @SerialName("normal") NORMAL("normal"),
    @SerialName("high") HIGH("high"),
    @SerialName("urgent") URGENT("urgent"),
}

@Serializable
enum class DutyStatus(val wireValue: String) {
    @SerialName("active") ACTIVE("active"),
    @SerialName("paused") PAUSED("paused"),
    @SerialName("ended") ENDED("ended"),
}

@Serializable
enum class DutyCatchUp(val wireValue: String) {
    @SerialName("next") NEXT("next"),
    @SerialName("all") ALL("all"),
}

@Serializable
enum class LinkType(val wireValue: String) {
    @SerialName("blocks") BLOCKS("blocks"),
    @SerialName("related") RELATED("related"),
}

/**
 * Wire shapes for the worker's REST API (docs/api.md). Field names match the
 * SQLite columns in shared/schema.ts so rows round-trip without mapping.
 */
@Immutable
@Serializable
data class Task(
    val id: String,
    val title: String,
    val notes: String? = null,
    val status: TaskStatus = TaskStatus.PENDING,
    val due_date: String? = null,
    @Serializable(with = StrictBooleanSerializer::class)
    val due_all_day: Boolean? = null,
    val recurrence: String? = null,
    val available_from: String? = null,
    val deadline: String? = null,
    val task_type: TaskType = TaskType.ACTION,
    val project_id: String? = null,
    val kickoff_note: String? = null,
    val session_log: String? = null,
    val defer_until: String? = null,
    val defer_kind: DeferKind = DeferKind.NONE,
    val focused_until: String? = null,
    val duty_id: String? = null,
    val parent_id: String? = null,
    @Serializable(with = FiniteDoubleSerializer::class)
    val position: Double? = null,
    val created_at: String = "",
    val updated_at: String = "",
    val occurrence_at: String? = null,
    val priority: Priority = Priority.NONE,
    val estimate_minutes: Int? = null,
    /** JSON array of tag ids, ascending, as stored. */
    val tag_ids: String = "[]",
) {
    val isDone get() = status == TaskStatus.DONE
    val isPlan get() = task_type == TaskType.PLAN
    val tagIds: List<String> get() = readTagIds(tag_ids)
}

/** `tagIdsOf` in shared/tags.ts. */
fun readTagIds(text: String): List<String> =
    if (text == "[]") emptyList() else runCatching { Json.parseToJsonElement(text).jsonArray.map { it.jsonPrimitive.content } }.getOrDefault(emptyList())

/** One step of the set a series makes. [dayOffset] counts days from the occurrence, null for no date. */
@Immutable
@Serializable
data class DutyStep(val title: String, val notes: String? = null, val estimateMinutes: Int? = null, val dayOffset: Int? = null) {
    /** Every field is written out, as the worker asks. */
    fun toJson() = JsonObject(linkedMapOf("title" to JsonPrimitive(title), "notes" to JsonPrimitive(notes), "estimateMinutes" to JsonPrimitive(estimateMinutes), "dayOffset" to JsonPrimitive(dayOffset)))
}

/** One this app can't read shows as none; edits that leave the steps alone never send it back. */
fun readSteps(text: String): List<DutyStep> =
    if (text == "[]") emptyList() else runCatching { Json.decodeFromString<List<DutyStep>>(text) }.getOrDefault(emptyList())

/** `dutyStepsText` in shared/dutyTemplate.ts: the one spelling a list of steps is stored in. */
fun writeSteps(steps: List<DutyStep>): String = JsonArray(steps.map { it.toJson() }).toString()

/** `tagIdsText` in shared/wire/rows.ts: the one spelling a set of tags is stored in. */
fun writeTagIds(ids: Iterable<String>): String = JsonArray(ids.toSortedSet().map(::JsonPrimitive)).toString()

@Immutable
@Serializable
data class Project(
    val id: String,
    val title: String,
    val status: ProjectStatus = ProjectStatus.ACTIVE,
    val created_at: String = "",
    val updated_at: String = "",
    val parent_id: String? = null,
    @Serializable(with = FiniteDoubleSerializer::class)
    val position: Double? = null,
) {
    val isActive get() = status == ProjectStatus.ACTIVE
}

/**
 * Projects hidden by archiving, each with the nearest archived project that hides it: itself or one above it.
 * The same rule as `archivedBy` in shared/readiness.ts. Loop-safe.
 */
fun archivedBy(projects: Collection<Project>): Map<String, String> {
    val byId = projects.associateBy { it.id }
    return buildMap {
        for (project in projects) {
            val seen = mutableSetOf<String>()
            var at: Project? = project
            while (at != null && seen.add(at.id)) {
                if (!at.isActive) { put(project.id, at.id); break }
                at = at.parent_id?.let(byId::get)
            }
        }
    }
}

/**
 * A recurring series (`DutyRowSchema` in shared/wire/rows.ts). [rrule], [dtstart] and [timezone] are its calendar and never
 * change after creation. The worker turns an occurrence into a task only once it is due, so a series can exist with no task yet.
 */
@Immutable
@Serializable
data class Duty(
    val id: String,
    val title: String,
    val notes: String? = null,
    val kickoff_note: String? = null,
    val task_type: TaskType = TaskType.ACTION,
    val project_id: String? = null,
    val rrule: String,
    val dtstart: String,
    val timezone: String? = null,
    val status: DutyStatus = DutyStatus.ACTIVE,
    val catch_up: DutyCatchUp = DutyCatchUp.NEXT,
    val last_spawned_at: String? = null,
    val next_occurrence_at: String? = null,
    val created_at: String = "",
    val updated_at: String = "",
    val priority: Priority = Priority.NONE,
    val estimate_minutes: Int? = null,
    /** JSON array of tag ids, ascending, as stored. */
    val tag_ids: String = "[]",
    /** JSON array of [DutyStep], in order, as stored. */
    val steps: String = "[]",
    /** How many days ahead its task appears; more if a step needs it. */
    val lead_days: Int = 0,
    /** The server has not seen this series yet, so [next_occurrence_at] is only its start day, which the rule may not fall on. Never stored. */
    @kotlinx.serialization.Transient val firstUnknown: Boolean = false,
) {
    /** The worker's test for an all-day occurrence (`allDay` in ops/duty.ts): no zone and noon UTC. Other occurrences of a zoneless series are timed. */
    val isAllDay get() = timezone == null && (next_occurrence_at ?: dtstart).endsWith("T12:00:00Z")
    val isEnded get() = status == DutyStatus.ENDED
    val isPaused get() = status == DutyStatus.PAUSED
    val stepList: List<DutyStep> get() = readSteps(steps)
    val tagIds: List<String> get() = readTagIds(tag_ids)
}

/** A flat label for tasks and routines (`TagRowSchema` in shared/wire/rows.ts). */
@Immutable
@Serializable
data class Tag(
    val id: String,
    val title: String,
    @Serializable(with = FiniteDoubleSerializer::class)
    val position: Double? = null,
    val created_at: String = "",
    val updated_at: String = "",
)

/** A named question over all tasks. [query_json] is read with `readStoredQuery`, because a newer app may have written it. */
@Immutable
@Serializable
data class SavedFilter(
    val id: String,
    val title: String,
    @Serializable(with = FiniteDoubleSerializer::class)
    val position: Double? = null,
    val query_json: String,
    val created_at: String = "",
    val updated_at: String = "",
)

@Immutable
@Serializable
data class TaskLink(
    val from_task_id: String,
    val to_task_id: String,
    val link_type: LinkType,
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
@Immutable
@Serializable
data class Workspace(
    val tasks: List<Task> = emptyList(),
    val projects: List<Project> = emptyList(),
    val links: List<TaskLink> = emptyList(),
    val syncedAtMillis: Long? = null,
    val duties: List<Duty> = emptyList(),
    val tags: List<Tag> = emptyList(),
    /** Unordered; see [savedFilters]. */
    val filters: List<SavedFilter> = emptyList(),
) {
    // Indices keep the first row for a repeated id, as the old firstOrNull lookups did. They stay out of the primary constructor so serialization, equals, hashCode and copy stay unchanged.
    private val tasksById: Map<String, Task> by lazy { tasks.asReversed().associateBy { it.id } }
    private val projectsById: Map<String, Project> by lazy { projects.asReversed().associateBy { it.id } }
    private val hiddenProjects: Map<String, String> by lazy { archivedBy(projects) }
    /** Projects that archiving does not hide: what lists and pickers offer. */
    val openProjects: List<Project> by lazy { projects.filter { it.id !in hiddenProjects } }
    /** Archived projects that can be reopened on their own. One under another archived project comes back only with that. */
    val archivedProjects: List<Project> by lazy { projects.filter { !it.isActive && !isHidden(it.parent_id) } }
    private val dutiesById: Map<String, Duty> by lazy { duties.asReversed().associateBy { it.id } }
    private val tagsById: Map<String, Tag> by lazy { tags.associateBy { it.id } }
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
            .filter { it.link_type == LinkType.BLOCKS }
            .groupBy({ it.to_task_id }, { it.from_task_id })
            .mapValues { (_, ids) -> ids.distinct() }
    }
    private val blockingBySource: Map<String, List<String>> by lazy {
        links.asSequence()
            .filter { it.link_type == LinkType.BLOCKS }
            .groupBy({ it.from_task_id }, { it.to_task_id })
            .mapValues { (_, ids) -> ids.distinct() }
    }
    private val relatedByTask: Map<String, List<String>> by lazy {
        val grouped = LinkedHashMap<String, MutableList<String>>()
        for (link in links) {
            if (link.link_type != LinkType.RELATED) continue
            grouped.getOrPut(link.from_task_id) { mutableListOf() }.add(link.to_task_id)
            grouped.getOrPut(link.to_task_id) { mutableListOf() }.add(link.from_task_id)
        }
        grouped.mapValues { (_, ids) -> ids.distinct() }
    }

    fun task(id: String): Task? = tasksById[id]
    fun duty(id: String?): Duty? = id?.let { dutiesById[it] }
    fun project(id: String?): Project? = id?.let { projectsById[it] }
    fun tag(id: String): Tag? = tagsById[id]
    fun filter(id: String): SavedFilter? = filters.find { it.id == id }
    /** Saved filters in list order, as sibling projects are ordered: by position, then the rest oldest first. */
    val savedFilters: List<SavedFilter> by lazy { filters.sortedWith(compareBy<SavedFilter, Double?>(nullsLast()) { it.position }.thenBy { it.created_at }.thenBy { it.id }) }
    /** In list order. An id whose tag is gone is left out. */
    fun tagsOf(ids: List<String>): List<Tag> = if (ids.isEmpty()) emptyList() else ids.mapNotNull(::tag).sortedWith(tagOrder)
    fun tagsOf(task: Task): List<Tag> = tagsOf(task.tagIds)
    /** The project and everything under it. */
    fun projectTree(id: String): Set<String> = subtreeIds(projects.associate { it.id to it.parent_id }, id)
    fun isHidden(projectId: String?): Boolean = projectId != null && projectId in hiddenProjects
    /** An active series makes nothing while an archived project hides it. */
    fun isStopped(duty: Duty): Boolean = duty.status == DutyStatus.ACTIVE && isHidden(duty.project_id)
    fun children(parentId: String): List<Task> = childrenByParent[parentId].orEmpty()
    fun blockersOf(taskId: String): List<Task> = blockersByTarget[taskId].orEmpty().mapNotNull(::task)
    fun blockingFrom(taskId: String): List<Task> = blockingBySource[taskId].orEmpty().mapNotNull(::task)
    fun relatedTo(taskId: String): List<Task> = relatedByTask[taskId].orEmpty().mapNotNull(::task)

    /** True when all workspace entities match, ignoring metadata such as [syncedAtMillis]. */
    fun sameContentAs(other: Workspace): Boolean =
        tasks == other.tasks && projects == other.projects && links == other.links && duties == other.duties && tags == other.tags && filters == other.filters
}

/**
 * Strict nullable boolean serializer for `due_all_day`: accepts only JSON `true`, `false`, or
 * `null` (rejects string `"true"`/`"false"`, which kotlinx.serialization's default Boolean
 * serializer otherwise accepts, and rejects integers like `0`/`1`).
 */
object StrictBooleanSerializer : KSerializer<Boolean?> {
    override val descriptor = PrimitiveSerialDescriptor("StrictBoolean", PrimitiveKind.BOOLEAN)

    override fun deserialize(decoder: Decoder): Boolean? {
        val element = (decoder as? JsonDecoder)?.decodeJsonElement() ?: return decoder.decodeBoolean()
        if (element is JsonNull) return null
        val primitive = element as? JsonPrimitive
            ?: throw SerializationException("Expected a boolean or null for due_all_day.")
        if (primitive.isString) {
            throw SerializationException("Expected a boolean for due_all_day, got string.")
        }
        return primitive.booleanOrNull
            ?: throw SerializationException("Expected a boolean or null for due_all_day.")
    }

    @OptIn(ExperimentalSerializationApi::class)
    override fun serialize(encoder: Encoder, value: Boolean?) {
        if (value == null) encoder.encodeNull() else encoder.encodeBoolean(value)
    }
}

/**
 * Strict nullable finite double serializer for `position`: accepts only JSON `null` or a
 * non-string JSON number that parses as a finite Double. Strings, booleans, objects/arrays,
 * and non-finite numbers fail deserialization.
 */
object FiniteDoubleSerializer : KSerializer<Double?> {
    override val descriptor = PrimitiveSerialDescriptor("FiniteDouble", PrimitiveKind.DOUBLE)

    override fun deserialize(decoder: Decoder): Double? {
        val element = (decoder as? JsonDecoder)?.decodeJsonElement()
            ?: return decoder.decodeDouble().takeIf { it.isFinite() }
                ?: throw SerializationException("Expected a finite number for position.")
        if (element is JsonNull) return null
        val primitive = element as? JsonPrimitive
            ?: throw SerializationException("Expected a finite number or null for position.")
        if (primitive.isString) {
            throw SerializationException("Expected a numeric value for position, got string.")
        }
        val content = primitive.content
        if (content == "true" || content == "false") {
            throw SerializationException("Expected a numeric value for position, got boolean.")
        }
        val value = primitive.doubleOrNull
            ?: throw SerializationException("Expected a finite number for position.")
        if (!value.isFinite()) {
            throw SerializationException("Expected a finite number for position.")
        }
        return value
    }

    @OptIn(ExperimentalSerializationApi::class)
    override fun serialize(encoder: Encoder, value: Double?) {
        if (value == null) {
            encoder.encodeNull()
        } else {
            if (!value.isFinite()) throw SerializationException("Cannot serialize non-finite position.")
            encoder.encodeDouble(value)
        }
    }
}
