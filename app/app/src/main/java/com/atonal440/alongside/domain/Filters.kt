package com.atonal440.alongside.domain

import androidx.compose.runtime.Immutable
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.SavedFilter
import com.atonal440.alongside.data.Workspace

// The filter over the task list, and the saved ones. Both are a [TaskQuery], which also decides what matches.
// The web app's counterpart is `pwa/src/domain/filters.ts`.

val QueryShow.label: String
    get() = when (this) {
        QueryShow.Ready -> "Ready"
        QueryShow.Focused -> "Focus"
        QueryShow.DueSoon -> "Due soon"
        QueryShow.Waiting -> "Waiting"
        QueryShow.Deferred -> "Napping"
        QueryShow.Someday -> "Someday"
        QueryShow.Done -> "Done"
    }

val QueryWhen.label: String
    get() = when (this) {
        QueryWhen.Overdue -> "Overdue"
        QueryWhen.Today -> "Today"
        QueryWhen.Week -> "Next 7 days"
        QueryWhen.Later -> "Later"
        QueryWhen.None -> "No date"
        QueryWhen.HasDeadline -> "Has a deadline"
    }

val QueryKind.label: String
    get() = when (this) {
        QueryKind.Action -> "Actions"
        QueryKind.Plan -> "Plans"
        QueryKind.Routine -> "Repeating"
        QueryKind.HasSteps -> "Has subtasks"
    }

val QuerySort.label: String
    get() = when (this) {
        QuerySort.Date -> "Due date"
        QuerySort.Priority -> "Priority"
        QuerySort.Created -> "Date added"
        QuerySort.Updated -> "Last change"
        QuerySort.Title -> "Title"
    }

/** What the task list opens on. */
val READY = TaskQuery(TASK_QUERY_VERSION, show = listOf(QueryShow.Ready))

/** Every unfinished task that carries a tag, whatever is holding it up. */
fun taggedWith(tagId: String) = TaskQuery(TASK_QUERY_VERSION, tags = QueryTags(any = listOf(tagId)))

/** What is ready and in no project. */
val INBOX_QUERY = READY.copy(projects = QueryProjects(listOf(null), includeSubprojects = true))

// ---------- Changing a query ----------

/** The list with [item] taken out if it is there, or added if it is not. Nothing left is null, because a query has no empty lists. */
fun <T> List<T>?.toggled(item: T): List<T>? = orEmpty().let { if (item in it) it - item else it + item }.ifEmpty { null }

/** With a project (null: tasks in none) put in or taken out. */
fun TaskQuery.projectToggled(id: String?): TaskQuery {
    val ids = projects?.ids.toggled(id) ?: return copy(projects = null)
    return copy(projects = projects?.copy(ids = ids) ?: QueryProjects(ids, includeSubprojects = true))
}

private fun QueryTags.orNone() = takeIf { it.any != null || it.all != null || it.none != null }

/** With one of the three lists of tags changed. */
fun TaskQuery.withTags(change: QueryTags.() -> QueryTags) = copy(tags = (tags ?: QueryTags()).change().orNone())

/** The query as it can be run and stored: the search box may hold spaces, alone or around the words. */
fun TaskQuery.tidied() = copy(text = text?.trim()?.ifEmpty { null })

/** Without the projects and tags that have been deleted. Leaving out something deleted leaves out nothing. */
fun TaskQuery.withoutMissing(ws: Workspace): TaskQuery {
    fun known(ids: List<String>?) = ids?.filter { ws.tag(it) != null }?.ifEmpty { null }
    val ids = projects?.ids?.filter { it == null || ws.project(it) != null }.orEmpty()
    return copy(
        projects = projects?.copy(ids = ids)?.takeIf { ids.isNotEmpty() },
        tags = tags?.let { QueryTags(known(it.any), known(it.all), known(it.none)).orNone() },
    )
}

// ---------- Asking about a query ----------

/** Whether both ask the same: the order of the values in a list means nothing, and by date is how a list is sorted anyway. */
fun TaskQuery.sameAs(other: TaskQuery) = inOneOrder() == other.inOneOrder()

private fun TaskQuery.inOneOrder() = copy(
    show = show?.sorted(), whens = whens?.sorted(), kinds = kinds?.sorted(), priority = priority?.sorted(),
    projects = projects?.run { copy(ids = ids.sortedBy { it.orEmpty() }, exclude = exclude == true) },
    tags = tags?.run { QueryTags(any?.sorted(), all?.sorted(), none?.sorted()) },
    sort = sort ?: QuerySort.Date,
)

/** Whether there is anything in it worth a name. */
val TaskQuery.isWorthSaving: Boolean get() = !tidied().copy(group = null).sameAs(READY)

/** The number on the filter button: what is chosen beyond the chip row and the search box. */
val TaskQuery.refinementCount: Int
    get() = listOf(whens, projects?.ids, kinds, tags?.any, tags?.all, tags?.none, priority).sumOf { it?.size ?: 0 } +
        listOf(maxEstimateMinutes != null, (sort ?: QuerySort.Date) != QuerySort.Date, show?.singleOrNull() !in CHIPS).count { it }

/** The one project (or [INBOX]) the list is narrowed to, where a new task is then filed. */
val TaskQuery.onlyProject: String? get() = projects?.takeIf { it.exclude != true && it.ids.size == 1 }?.let { it.ids.single() ?: INBOX }

/** The quick views, always on show above the list. */
val CHIPS = listOf(QueryShow.Ready, QueryShow.Focused, QueryShow.DueSoon, QueryShow.Waiting, QueryShow.Someday)

/** What the query keeps, one phrase for each condition, and how it is sorted. */
fun TaskQuery.describe(ws: Workspace): List<String> {
    fun List<String>.either() = joinToString(" or ")
    fun projectName(id: String?) = if (id == null) "no project" else if (ws.project(id) == null) "a deleted project" else ws.pathTitle(id)
    fun tagNames(ids: List<String>) = ws.tagsOf(ids).map { "@${it.title}" } + ids.filter { ws.tag(it) == null }.map { "a deleted tag" }
    return listOfNotNull(
        show?.sorted()?.map { it.label }?.either(),
        whens?.sorted()?.map { it.label }?.either(),
        projects?.run {
            val itself = if (includeSubprojects || ids.all { it == null }) "" else " itself"
            "${if (exclude == true) "not in" else "in"} ${ids.map(::projectName).either()}$itself"
        },
        kinds?.sorted()?.map { it.label }?.either(),
        tags?.any?.let(::tagNames)?.either(),
        tags?.all?.let(::tagNames)?.joinToString(" and "),
        tags?.none?.let(::tagNames)?.either()?.let { "without $it" },
        priority?.sortedDescending()?.map { if (it == Priority.NONE) "no priority" else it.label }?.either(),
        maxEstimateMinutes?.let { "up to ${formatEstimate(it)}" },
        text?.let { "“$it”" },
        sort?.takeIf { it != QuerySort.Date }?.let { "sorted by ${it.label.lowercase()}" },
    )
}

// ---------- What the list shows ----------

/**
 * Whether a subtask that matches is a row of its own. It is when the query asks about what a subtask has for itself, since a
 * short or overdue errand is often a step of something bigger. Otherwise subtasks are only in their task.
 */
private val TaskQuery.findsSubtasks: Boolean
    get() = tags != null || priority != null || maxEstimateMinutes != null || text != null || whens?.any { it != QueryWhen.None } == true

/** The rows of the task list for a query. */
fun Board.listed(query: TaskQuery): QueryResult {
    val tidy = query.tidied()
    // What was finished is wanted latest first, unless another order was chosen.
    val found = find(if (tidy.sort == null && tidy.show == listOf(QueryShow.Done)) tidy.copy(sort = QuerySort.Updated) else tidy)
    return if (tidy.findsSubtasks) found else found.copy(tasks = found.tasks.filter { it.task.parent_id == null || ws.task(it.task.parent_id) == null })
}

// ---------- Saved filters ----------

/** What was chosen on this phone: a saved filter to follow, and a query of its own or changes to that filter. */
@Immutable
data class ChosenFilter(val openId: String? = null, val draft: TaskQuery? = null)

enum class FilterProblem(val text: String) {
    Newer("This was saved by a newer version of Alongside. Update the app to use it."),
    Unreadable("This filter can't be read. Delete it and save it again."),
}

/** What narrows the task list now. */
@Immutable
data class CurrentFilter(
    /** The saved filter that is open. */
    val saved: SavedFilter? = null,
    /** Null when the open filter can't be read. */
    val query: TaskQuery? = READY,
    val problem: FilterProblem? = null,
    /** The open filter has changes that are not saved. */
    val changed: Boolean = false,
) {
    /** The list as it opens, with its Focus section and what is on the side. */
    val isPlainReady: Boolean get() = saved == null && query?.tidied()?.sameAs(READY) == true
}

/** While there is no draft the saved filter is followed, so an edit from another device shows at once. */
fun ChosenFilter.on(ws: Workspace): CurrentFilter {
    val saved = openId?.let(ws::filter)
        // A sync can delete a project or tag that is being filtered by; that part ends with it. A saved filter says so instead.
        ?: return CurrentFilter(query = draft?.withoutMissing(ws) ?: READY)
    return when (val stored = readStoredQuery(saved.query_json)) {
        StoredQuery.Newer -> CurrentFilter(saved, null, FilterProblem.Newer)
        StoredQuery.Unreadable -> CurrentFilter(saved, null, FilterProblem.Unreadable)
        is StoredQuery.Read -> CurrentFilter(saved, draft ?: stored.query, changed = draft?.tidied()?.sameAs(stored.query) == false)
    }
}

/** With [query] as the draft, or none when it is what the open filter already asks, so that the filter is followed again. */
fun ChosenFilter.changedTo(query: TaskQuery, ws: Workspace): ChosenFilter {
    val stored = openId?.let(ws::filter)?.let { readStoredQuery(it.query_json) } as? StoredQuery.Read
    return copy(draft = query.takeUnless { stored != null && it.sameAs(stored.query) })
}

/** One line for a dialog about to delete a project or tag, or null when no saved filter names it. */
fun Workspace.namedByLine(id: String): String? {
    val names = savedFilters.filter { filter ->
        val query = (readStoredQuery(filter.query_json) as? StoredQuery.Read)?.query
        listOf(query?.projects?.ids, query?.tags?.any, query?.tags?.all, query?.tags?.none).any { it != null && id in it }
    }.map { "“${it.title}”" }
    return when (names.size) {
        0 -> null
        1 -> "The saved filter ${names[0]} names it and will need a change."
        else -> "The saved filters ${names.joinToString(", ")} name it and will need a change."
    }
}
