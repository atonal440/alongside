package com.atonal440.alongside.domain

import androidx.compose.runtime.Immutable
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Task
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import java.time.LocalDate

/**
 * A question over all tasks: what a saved filter stores. Different fields are combined with "and", values inside a field
 * with "or". This is a port of `shared/taskQuery.ts`, and both run `shared/task-query-cases.json`: change all three together.
 */
@Immutable
@Serializable
data class TaskQuery(
    val version: Int,
    /** Null: every unfinished task. */
    val show: List<QueryShow>? = null,
    @SerialName("when") val whens: List<QueryWhen>? = null,
    val projects: QueryProjects? = null,
    val kinds: List<QueryKind>? = null,
    val tags: QueryTags? = null,
    val priority: List<Priority>? = null,
    /** Tasks with no estimate do not match. */
    val maxEstimateMinutes: Int? = null,
    /** Looked for in the title, the notes, the project's path, and `@` with each tag's name. */
    val text: String? = null,
    val sort: QuerySort? = null,
    val group: QueryGroup? = null,
)

/** A null among [ids] stands for tasks with no project. */
@Immutable
@Serializable
data class QueryProjects(val ids: List<String?>, val includeSubprojects: Boolean, val exclude: Boolean? = null)

@Immutable
@Serializable
data class QueryTags(val any: List<String>? = null, val all: List<String>? = null, val none: List<String>? = null)

@Serializable
enum class QueryShow {
    @SerialName("ready") Ready,
    @SerialName("focused") Focused,
    @SerialName("due_soon") DueSoon,
    @SerialName("waiting") Waiting,
    @SerialName("deferred") Deferred,
    @SerialName("someday") Someday,
    @SerialName("done") Done,
}

@Serializable
enum class QueryWhen {
    @SerialName("overdue") Overdue,
    @SerialName("today") Today,
    @SerialName("week") Week,
    @SerialName("later") Later,
    @SerialName("none") None,
    @SerialName("has_deadline") HasDeadline,
}

@Serializable
enum class QueryKind {
    @SerialName("action") Action,
    @SerialName("plan") Plan,
    @SerialName("routine") Routine,
    @SerialName("has_steps") HasSteps,
}

@Serializable
enum class QuerySort {
    @SerialName("date") Date,
    @SerialName("priority") Priority,
    @SerialName("created") Created,
    @SerialName("updated") Updated,
    @SerialName("title") Title,
}

@Serializable
enum class QueryGroup {
    @SerialName("date") Date,
    @SerialName("project") Project,
}

const val TASK_QUERY_VERSION = 1
const val QUERY_TEXT_MAX = 200
private const val QUERY_IDS_MAX = 100
/** `ESTIMATE_MINUTES_MAX` in shared/wire/rows.ts. */
private const val ESTIMATE_MINUTES_MAX = 60_000

private val PROJECT_ID = Regex("p_[0-9A-Za-z_-]{5,64}")
private val TAG_ID = Regex("g_[0-9A-Za-z_-]{5,64}")

@OptIn(ExperimentalSerializationApi::class)
private val queryJson = Json { explicitNulls = false }

sealed interface StoredQuery {
    data class Read(val query: TaskQuery) : StoredQuery
    /** Made by a newer app: list it by name and ask for an update rather than guess what it means. */
    data object Newer : StoredQuery
    data object Unreadable : StoredQuery
}

/** Reads a saved filter's `query_json`. Syncing only checks that it is an object with a version. */
fun readStoredQuery(text: String): StoredQuery = try {
    val raw = queryJson.parseToJsonElement(text)
    val version = ((raw as? JsonObject)?.get("version") as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
    if (version != null && version > TASK_QUERY_VERSION) {
        StoredQuery.Newer
    } else {
        val query = queryJson.decodeFromJsonElement(TaskQuery.serializer(), raw)
        // The decoder lets a null or a quoted number pass. Neither comes back the same.
        val exact = queryJson.encodeToJsonElement(TaskQuery.serializer(), query) == raw
        query.copy(text = query.text?.trim()).takeIf { exact && it.isValid }?.let(StoredQuery::Read) ?: StoredQuery.Unreadable
    }
} catch (_: SerializationException) {
    StoredQuery.Unreadable
}

/** The query as commands carry it: what is null is left out. */
fun TaskQuery.toJson(): JsonElement = queryJson.encodeToJsonElement(TaskQuery.serializer(), this)

/** `taskQueryText` in shared/taskQuery.ts: the one spelling a query is stored in. */
fun TaskQuery.storedText(): String = toJson().toString()

private val TaskQuery.isValid: Boolean
    get() {
        val tagLists = tags?.let { listOf(it.any, it.all, it.none) }
        val lists = listOf(show, whens, projects?.ids, kinds, priority) + tagLists.orEmpty()
        return version == TASK_QUERY_VERSION &&
            lists.filterNotNull().all { it.isNotEmpty() && it.size <= QUERY_IDS_MAX && it.distinct().size == it.size } &&
            projects?.ids.orEmpty().filterNotNull().all(PROJECT_ID::matches) &&
            (tagLists == null || tagLists.any { it != null }) && tagLists.orEmpty().filterNotNull().flatten().all(TAG_ID::matches) &&
            (maxEstimateMinutes == null || maxEstimateMinutes in 1..ESTIMATE_MINUTES_MAX) &&
            (text == null || text.length in 1..QUERY_TEXT_MAX)
    }

@Immutable
data class QueryResult(
    /** In the query's order. A step is an entry of its own; how it is drawn is up to the view. */
    val tasks: List<TaskFacts>,
    /** Named by the query but deleted since. Nothing matches them. */
    val missingProjects: List<String>,
    val missingTags: List<String>,
    /** The query leaves out something that was deleted. Ignoring that would widen it, so it matches nothing until it is edited. */
    val needsEdit: Boolean,
)

/** Runs [query] over the whole workspace. */
fun Board.find(query: TaskQuery): QueryResult {
    val named = query.projects?.ids.orEmpty()
    val missingProjects = named.filterNotNull().filter { ws.project(it) == null }
    val missingTags = query.tags?.let { it.any.orEmpty() + it.all.orEmpty() + it.none.orEmpty() }.orEmpty().distinct().filter { ws.tag(it) == null }
    val excluding = query.projects?.exclude == true
    val needsEdit = (excluding && missingProjects.isNotEmpty()) || query.tags?.none.orEmpty().any { ws.tag(it) == null }
    if (needsEdit) return QueryResult(emptyList(), missingProjects, missingTags, needsEdit = true)

    fun covered(ids: List<String?>): Set<String> = ids.filterNotNull().filter { ws.project(it) != null }
        .flatMapTo(HashSet()) { if (query.projects?.includeSubprojects == true) ws.projectTree(it) else setOf(it) }
    val inProjects = covered(named)
    // Archiving hides unfinished tasks, unless the query names the hidden project itself.
    val opened = if (excluding) emptySet() else covered(named.filter(ws::isHidden))
    val paths = HashMap<String, String>()
    val text = query.text?.lowercase()

    fun matches(task: Task): Boolean {
        val project = task.project_id
        if (!task.isDone && ws.isHidden(project) && project !in opened) return false
        if (query.projects != null && (if (project == null) null in named else project in inProjects) == excluding) return false
        if (query.priority != null && task.priority !in query.priority) return false
        if (query.maxEstimateMinutes != null && (task.estimate_minutes == null || task.estimate_minutes > query.maxEstimateMinutes)) return false
        if (query.tags != null) {
            val on = ws.tagsOf(task).mapTo(HashSet()) { it.id }
            val (any, all, none) = query.tags
            if (any?.none { it in on } == true || all?.all { it in on } == false || none?.any { it in on } == true) return false
        }
        if (text != null) {
            val path = project?.let { paths.getOrPut(it) { ws.pathTitle(it) } }
            if ((listOfNotNull(task.title, task.notes, path) + ws.tagsOf(task).map { "@${it.title}" }).none { text in it.lowercase() }) return false
        }
        return query.kinds == null || query.kinds.any { kind ->
            when (kind) {
                QueryKind.Action -> !task.isPlan
                QueryKind.Plan -> task.isPlan
                QueryKind.Routine -> task.duty_id != null || task.recurrence != null
                QueryKind.HasSteps -> ws.children(task.id).isNotEmpty()
            }
        }
    }

    fun falls(task: Task, dates: OwnDates): Boolean {
        val day = dates.first
        return query.whens == null || query.whens.any { on ->
            when (on) {
                QueryWhen.Overdue -> !task.isDone && dates.passed
                QueryWhen.Today -> day == today
                QueryWhen.Week -> day != null && day >= today && day <= today.plusDays(6)
                QueryWhen.Later -> day != null && day > today.plusDays(6)
                QueryWhen.None -> day == null
                QueryWhen.HasDeadline -> task.deadline != null
            }
        }
    }

    val found = ws.tasks.filter(::matches).mapNotNull { task ->
        val dates = ownDates(task, now, zone)
        if (!falls(task, dates)) return@mapNotNull null
        facts(task.id)?.takeIf { query.show?.any { show -> shows(it, show, dates.first) } ?: !it.isDone }?.let { Found(it, dates) }
    }
    return QueryResult(found.sortedWith(inOrder(query.sort ?: QuerySort.Date)).map { it.facts }, missingProjects, missingTags, needsEdit = false)
}

/** Whether a task is one of those a status stands for. [day] is the first of its own dates. */
fun Board.shows(facts: TaskFacts, show: QueryShow, day: LocalDate? = ownDates(facts.task, now, zone).first): Boolean {
    val putOff = !facts.isSomeday && (facts.isNapping || facts.notYetOpen)
    return when (show) {
        QueryShow.Done -> facts.isDone
        QueryShow.Ready -> facts.isReadyButForArchiving
        // The focus alone, unlike `TaskFacts.isFocused`.
        QueryShow.Focused -> !facts.isDone && parseInstant(facts.task.focused_until)?.let { it > now } == true
        QueryShow.DueSoon -> !facts.isDone && !facts.isSomeday && !putOff && day != null && day <= today.plusDays(3)
        QueryShow.Waiting -> !facts.isDone && facts.isBlocked
        QueryShow.Deferred -> !facts.isDone && putOff
        QueryShow.Someday -> facts.isSomeday
    }
}

private class Found(val facts: TaskFacts, val dates: OwnDates) {
    val task get() = facts.task
}

private fun inOrder(sort: QuerySort): Comparator<Found> {
    val oldest = compareBy<Found> { parseInstant(it.task.created_at) }.thenBy { it.task.id }
    // Within a day, what has a time comes first.
    val byDate = compareBy<Found, LocalDate?>(nullsLast()) { it.dates.first }
        .thenBy(nullsLast()) { found -> found.task.due_date?.takeIf { found.task.due_all_day == false && found.dates.dueDay == found.dates.first } }
    return when (sort) {
        QuerySort.Date -> byDate.then(oldest)
        QuerySort.Priority -> compareByDescending<Found> { it.task.priority }.then(byDate).then(oldest)
        QuerySort.Created -> compareByDescending<Found> { parseInstant(it.task.created_at) }.thenBy { it.task.id }
        QuerySort.Updated -> compareByDescending<Found> { parseInstant(it.task.updated_at) }.thenBy { it.task.id }
        QuerySort.Title -> compareBy<Found> { it.task.title.lowercase() }.then(oldest)
    }
}
