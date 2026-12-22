package com.atonal440.alongside

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.DeferKind
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.LinkType
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.ProjectStatus
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLink
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.INBOX_QUERY
import com.atonal440.alongside.domain.QueryShow
import com.atonal440.alongside.domain.READY
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.listed
import com.atonal440.alongside.domain.projectToggled
import com.atonal440.alongside.domain.TemporalPoint
import com.atonal440.alongside.domain.deadlineBoundary
import com.atonal440.alongside.domain.displayDate
import com.atonal440.alongside.domain.dueDayOf
import com.atonal440.alongside.domain.friendlyTime
import com.atonal440.alongside.domain.parseInstant
import com.atonal440.alongside.domain.parseTemporalPoint
import com.atonal440.alongside.domain.recurrenceLabel
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset

class TaskLogicTest {
    private val now = Instant.parse("2026-06-09T12:00:00Z")
    private fun task(id: String, block: Task.() -> Task = { this }) =
        Task(id = id, title = id, created_at = "2026-01-01T00:00:00Z", updated_at = "2026-01-01T00:00:00Z").block()

    @Test
    fun `task rows parse with unknown fields and reject non-boolean due_all_day or non-numeric position`() {
        val json = """[{"id":"t_1","title":"A","status":"pending","due_all_day":true,"defer_kind":"none","task_type":"plan","future_column":42,"created_at":"x","updated_at":"x"},
            {"id":"t_2","title":"B","due_all_day":null,"created_at":"x","updated_at":"x"},
            {"id":"t_3","title":"C","due_all_day":false,"created_at":"x","updated_at":"x"}]"""
        val rows = AlongsideApi.json.decodeFromString<List<Task>>(json)
        assertEquals(listOf(true, null, false), rows.map { it.due_all_day })
        val positions = AlongsideApi.json.decodeFromString<List<Task>>(
            """[{"id":"a","title":"A","position":2.5},{"id":"b","title":"B","position":null}]""",
        ).map { it.position }
        assertEquals(listOf(2.5, null), positions)
        assertTrue(rows[0].isPlan)

        try {
            AlongsideApi.json.decodeFromString<Task>("""{"id":"t_bad1","title":"A","due_all_day":1}""")
            fail("Expected integer due_all_day to be rejected")
        } catch (_: SerializationException) {}

        try {
            AlongsideApi.json.decodeFromString<Task>("""{"id":"t_bad2","title":"A","position":"position"}""")
            fail("Expected string position to be rejected")
        } catch (_: SerializationException) {}
    }

    @Test
    fun `instants parse in every spelling the worker uses`() {
        assertEquals(Instant.parse("2026-10-24T18:00:00Z"), parseInstant("2026-10-24T18:00:00Z"))
        assertEquals(Instant.parse("2026-10-24T18:00:00Z"), parseInstant("2026-10-24 18:00:00"))
        assertEquals(Instant.parse("2026-10-24T12:00:00Z"), parseInstant("2026-10-24"))
        assertNull(parseInstant("not a date"))
    }

    @Test
    fun `a date deadline closes at the start of the next local day`() {
        val point = parseTemporalPoint("""{"kind":"date","date":"2026-10-15","timezone":"America/Los_Angeles"}""")
        assertEquals(TemporalPoint.OnDate(LocalDate.of(2026, 10, 15), ZoneId.of("America/Los_Angeles")), point)
        assertEquals(Instant.parse("2026-10-16T07:00:00Z"), point!!.deadlineBoundary())
        assertNull(parseTemporalPoint("""{"kind":"date"}"""))
    }

    @Test
    fun `tasks land in the right buckets`() {
        val future = now.plusSeconds(3600).toString()
        val ws = Workspace(
            tasks = listOf(
                task("ready"),
                task("focused") { copy(focused_until = future) },
                task("napping") { copy(defer_kind = DeferKind.UNTIL, defer_until = future) },
                task("woke") { copy(defer_kind = DeferKind.UNTIL, defer_until = now.minusSeconds(60).toString()) },
                task("someday") { copy(defer_kind = DeferKind.SOMEDAY) },
                task("blocked"),
                task("done") { copy(status = TaskStatus.DONE) },
                task("child") { copy(parent_id = "ready") },
            ),
            links = listOf(TaskLink("ready", "blocked", LinkType.BLOCKS)),
        )
        val board = Board(ws, now, ZoneOffset.UTC)
        fun ids(show: QueryShow) = board.listed(READY.copy(show = listOf(show))).tasks.map { it.task.id }.toSet()
        assertEquals(setOf("ready", "focused", "woke"), ids(QueryShow.Ready))
        assertEquals(setOf("focused"), ids(QueryShow.Focused))
        assertEquals(setOf("napping"), ids(QueryShow.Deferred))
        assertEquals(setOf("someday"), ids(QueryShow.Someday))
        assertEquals(setOf("blocked"), ids(QueryShow.Waiting))
        assertEquals(setOf("done"), ids(QueryShow.Done))
        QueryShow.entries.forEach { assertEquals(ids(it).size, board.showCounts[it]) }
        assertEquals(1, board.facts("ready")!!.subtasks.size)
    }

    @Test
    fun `a finished blocker stops blocking`() {
        val ws = Workspace(
            tasks = listOf(task("first") { copy(status = TaskStatus.DONE) }, task("second")),
            links = listOf(TaskLink("first", "second", LinkType.BLOCKS)),
        )
        assertFalse(Board(ws, now, ZoneOffset.UTC).facts("second")!!.isWaiting)
    }

    @Test
    fun `focused tasks sort first, then soonest`() {
        val ws = Workspace(
            tasks = listOf(
                task("later") { copy(due_date = now.plusSeconds(86_400 * 5).toString()) },
                task("undated"),
                task("soon") { copy(due_date = now.plusSeconds(86_400).toString()) },
                task("focus") { copy(focused_until = now.plusSeconds(3600).toString()) },
            ),
        )
        assertEquals(listOf("focus", "soon", "later", "undated"), Board(ws, now, ZoneOffset.UTC).facts.sortedWith(Board.SOONEST).map { it.task.id })
    }

    @Test
    fun `project filter treats no project as the inbox`() {
        val ws = Workspace(tasks = listOf(task("a") { copy(project_id = "p_1") }, task("b")))
        val inbox = Board(ws, now, ZoneOffset.UTC).listed(INBOX_QUERY).tasks.map { it.task.id }
        assertEquals(listOf("b"), inbox)
    }

    @Test
    fun `recurrence rules read as plain words`() {
        assertEquals("Every 3 days", recurrenceLabel(task("x") { copy(recurrence = "FREQ=DAILY;INTERVAL=3") }))
        assertEquals("Weekly", recurrenceLabel(task("x") { copy(recurrence = "FREQ=WEEKLY;BYDAY=MO") }))
        assertEquals("Every 3 months", recurrenceLabel(task("x") { copy(recurrence = "RRULE:FREQ=MONTHLY;INTERVAL=3") }))
        assertEquals("Routine", recurrenceLabel(task("x") { copy(duty_id = "d_1") }))
        assertNull(recurrenceLabel(task("x")))
    }

    @Test
    fun `subtasks inherit the latest opening and the earliest deadline`() {
        val opens = now.plusSeconds(86_400 * 2)
        val ws = Workspace(
            tasks = listOf(
                task("parent") { copy(available_from = """{"kind":"instant","at":"$opens","timezone":"UTC"}""",
                    deadline = """{"kind":"date","date":"2026-01-10","timezone":"UTC"}""") },
                task("child") { copy(parent_id = "parent", deadline = """{"kind":"date","date":"2026-02-01","timezone":"UTC"}""") },
            ),
        )
        val child = Board(ws, now, ZoneOffset.UTC).facts("child")!!
        assertEquals(opens, child.opensAt)
        assertTrue(child.isWaiting)
        assertEquals(Instant.parse("2026-01-11T00:00:00Z"), child.deadline)
    }

    @Test
    fun `a blocker on a parent makes its subtasks wait`() {
        val ws = Workspace(
            tasks = listOf(task("first"), task("parent"), task("child") { copy(parent_id = "parent") }),
            links = listOf(TaskLink("first", "parent", LinkType.BLOCKS)),
        )
        val child = Board(ws, now, ZoneOffset.UTC).facts("child")!!
        assertTrue(child.isBlocked)
        assertTrue(child.isWaiting)
    }

    @Test
    fun `a timed deadline reads its date and time in its own zone`() {
        val point = parseTemporalPoint("""{"kind":"instant","at":"2026-10-25T01:00:00Z","timezone":"America/Los_Angeles"}""") as TemporalPoint.At
        assertEquals(LocalDate.of(2026, 10, 24), point.displayDate())
        // Some locales put a narrow no-break space before am/pm.
        assertEquals("6 pm", friendlyTime(point.at, point.zone).replace(' ', ' '))
    }

    @Test
    fun `all-day noon-UTC due dates keep their UTC calendar day across extreme timezones`() {
        val noonUtc = Instant.parse("2026-06-09T12:00:00Z")
        val auckland = ZoneId.of("Pacific/Auckland") // UTC+12/+13: noon UTC is next day locally
        val honolulu = ZoneId.of("Pacific/Honolulu") // UTC-10
        assertEquals(LocalDate.of(2026, 6, 9), dueDayOf(noonUtc, allDay = true, zone = auckland))
        assertEquals(LocalDate.of(2026, 6, 9), dueDayOf(noonUtc, allDay = true, zone = honolulu))
        assertEquals(LocalDate.of(2026, 6, 10), dueDayOf(noonUtc, allDay = false, zone = auckland))

        val ws = Workspace(tasks = listOf(task("t_allday") { copy(due_date = "2026-06-09T12:00:00Z", due_all_day = true) }))
        // On June 9 morning in Auckland (June 8 22:00Z), June 9 all-day is TODAY, not tomorrow!
        val aucklandMorning = Instant.parse("2026-06-08T22:00:00Z")
        val facts = Board(ws, aucklandMorning, auckland).facts("t_allday")!!
        assertEquals(LocalDate.of(2026, 6, 9), facts.targetDay)
        assertFalse(facts.isOverdue)
    }

    @Test
    fun `readiness matches shared parity fixture across all cases`() {
        val stream = javaClass.classLoader!!.getResourceAsStream("readiness-parity-cases.json")
            ?: error("readiness-parity-cases.json missing from test resources")
        val root = AlongsideApi.json.parseToJsonElement(stream.bufferedReader().readText()).jsonObject
        val fixtureNow = Instant.parse(root["now"]!!.jsonPrimitive.content)
        val cases = root["cases"]!!.jsonArray
        assertTrue(cases.size >= 8)

        for (element in cases) {
            val c = element.jsonObject
            val name = c["name"]!!.jsonPrimitive.content
            val tasks = c["tasks"]!!.jsonArray.map { raw ->
                val obj = raw.jsonObject
                Task(
                    id = obj["id"]!!.jsonPrimitive.content,
                    title = obj["id"]!!.jsonPrimitive.content,
                    status = obj["status"]?.let { AlongsideApi.json.decodeFromJsonElement(TaskStatus.serializer(), it) } ?: TaskStatus.PENDING,
                    parent_id = obj["parent_id"]?.jsonPrimitive?.content,
                    project_id = obj["project_id"]?.jsonPrimitive?.content,
                    defer_kind = obj["defer_kind"]?.let { AlongsideApi.json.decodeFromJsonElement(DeferKind.serializer(), it) } ?: DeferKind.NONE,
                    defer_until = obj["defer_until"]?.jsonPrimitive?.content,
                    available_from = obj["available_from"]?.jsonPrimitive?.content,
                    deadline = obj["deadline"]?.jsonPrimitive?.content,
                    focused_until = obj["focused_until"]?.jsonPrimitive?.content,
                    kickoff_note = obj["kickoff_note"]?.jsonPrimitive?.content,
                    session_log = obj["session_log"]?.jsonPrimitive?.content,
                    updated_at = obj["updated_at"]?.jsonPrimitive?.content ?: "2025-01-01T00:00:00Z",
                )
            }
            val links = c["links"]!!.jsonArray.map { raw ->
                val obj = raw.jsonObject
                TaskLink(
                    from_task_id = obj["from_task_id"]!!.jsonPrimitive.content,
                    to_task_id = obj["to_task_id"]!!.jsonPrimitive.content,
                    link_type = AlongsideApi.json.decodeFromJsonElement(LinkType.serializer(), obj["link_type"]!!),
                )
            }
            val projects = c["projects"]?.jsonArray.orEmpty().map { raw ->
                val obj = raw.jsonObject
                Project(
                    id = obj["id"]!!.jsonPrimitive.content,
                    title = obj["id"]!!.jsonPrimitive.content,
                    parent_id = obj["parent_id"]!!.jsonPrimitive.contentOrNull,
                    status = AlongsideApi.json.decodeFromJsonElement(ProjectStatus.serializer(), obj["status"]!!),
                )
            }
            val targetId = c["target"]!!.jsonPrimitive.content
            val expectedReady = c["ready"]!!.jsonPrimitive.boolean
            val board = Board(Workspace(tasks = tasks, projects = projects, links = links), fixtureNow, ZoneOffset.UTC)
            val facts = board.facts(targetId)!!
            assertEquals("Parity case failed: $name", expectedReady, facts.isReady)
        }
    }

    @Test
    fun `parseInstant fast path matches standard ISO, SQLite, offset, and invalid inputs`() {
        assertEquals(Instant.parse("2026-10-24T18:00:00Z"), parseInstant("2026-10-24T18:00:00Z"))
        assertEquals(Instant.parse("2026-10-24T18:00:00.123Z"), parseInstant("2026-10-24T18:00:00.123Z"))
        assertEquals(Instant.parse("2026-10-24T18:00:00.123456789Z"), parseInstant("2026-10-24T18:00:00.123456789Z"))
        assertEquals(Instant.parse("2026-10-24T12:30:00Z"), parseInstant("2026-10-24T18:00:00+05:30"))
        assertEquals(Instant.parse("2026-10-24T18:00:00Z"), parseInstant("2026-10-24 18:00:00"))
        assertEquals(Instant.parse("2026-10-24T18:00:00Z"), parseInstant("2026-10-24T18:00:00"))
        assertEquals(Instant.parse("2024-02-29T12:00:00Z"), parseInstant("2024-02-29"))
        assertNull(parseInstant(null))
        assertNull(parseInstant(""))
        assertNull(parseInstant("   "))
        assertNull(parseInstant("2026-02-30"))
        assertNull(parseInstant("2026-13-01"))
        assertNull(parseInstant("2026-01-01T25:00:00Z"))
        assertNull(parseInstant("2026-10-24 18:00:00Z"))
    }

    @Test
    fun `workspace indices and sameContentAs work across entities`() {
        val p1 = Project("p_1", "Alpha")
        val d1 = Duty("d_1", "Daily", rrule = "FREQ=DAILY", dtstart = "2026-10-25T12:00:00Z")
        val ws1 = Workspace(
            tasks = listOf(
                task("parent"),
                task("c3") { copy(parent_id = "parent", position = null, created_at = "2026-01-02T00:00:00Z") },
                task("c2") { copy(parent_id = "parent", position = 2.0, created_at = "2026-01-01T00:00:00Z") },
                task("c1") { copy(parent_id = "parent", position = 1.0, created_at = "2026-01-03T00:00:00Z") },
            ),
            projects = listOf(p1),
            links = listOf(TaskLink("c1", "c2", LinkType.BLOCKS)),
            syncedAtMillis = 100L,
            duties = listOf(d1),
        )
        val ws2 = ws1.copy(syncedAtMillis = 999L)
        assertTrue(ws1.sameContentAs(ws2))
        assertFalse(ws1.sameContentAs(ws1.copy(tasks = ws1.tasks.dropLast(1))))
        assertFalse(ws1.sameContentAs(ws1.copy(projects = emptyList())))
        assertFalse(ws1.sameContentAs(ws1.copy(links = emptyList())))
        assertFalse(ws1.sameContentAs(ws1.copy(duties = emptyList())))
        assertFalse(ws1.sameContentAs(ws1.copy(filters = listOf(com.atonal440.alongside.data.SavedFilter("f_1", "One", query_json = "{}")))))

        assertEquals("parent", ws1.task("parent")?.id)
        assertNull(ws1.task("missing"))
        assertEquals(p1, ws1.project("p_1"))
        assertEquals(d1, ws1.duty("d_1"))
        assertEquals(listOf("c1", "c2", "c3"), ws1.children("parent").map { it.id })
    }

    @Test
    fun `board computes facts and todayProgress accurately on a larger workspace`() {
        val dueToday = now.toString()
        val tasks = (0 until 300).map { i ->
            when {
                i < 50 -> task("t_$i") { copy(status = TaskStatus.DONE, updated_at = dueToday) }
                i < 100 -> task("t_$i") { copy(due_date = dueToday) }
                else -> task("t_$i")
            }
        } + (0 until 100).map { i ->
            task("sub_$i") { copy(parent_id = "t_${50 + i}") }
        }
        val links = (0 until 100).map { i ->
            TaskLink("t_${100 + i}", "t_${200 + i}", LinkType.BLOCKS)
        }
        val board = Board(Workspace(tasks = tasks, links = links), now, ZoneOffset.UTC)
        assertEquals(300, board.facts.size)
        assertEquals(150, board.counts.ready)
        assertEquals(100, board.counts.waiting)
        assertEquals(50, board.counts.done)
        assertEquals(50 to 50, board.todayProgress())
        assertEquals(1, board.facts("t_50")!!.subtasks.size)
        assertTrue(board.facts("t_200")!!.isBlocked)
        assertFalse(board.facts("t_100")!!.isBlocked)
    }

    @Test
    fun `workspace link indices and TaskFacts inheritance flags work cleanly`() {
        val parent = task("parent") {
            copy(
                available_from = """{"kind":"date","date":"2026-10-10","timezone":"UTC"}""",
                deadline = """{"kind":"date","date":"2026-10-20","timezone":"UTC"}""",
            )
        }
        val child = task("child") { copy(parent_id = "parent") }
        val blocker = task("blocker")
        val unlocked = task("unlocked")
        val peer = task("peer")
        val ws = Workspace(
            tasks = listOf(parent, child, blocker, unlocked, peer),
            links = listOf(
                TaskLink("blocker", "child", LinkType.BLOCKS),
                TaskLink("blocker", "child", LinkType.BLOCKS), // duplicate link
                TaskLink("child", "unlocked", LinkType.BLOCKS),
                TaskLink("child", "peer", LinkType.RELATED),
            ),
        )
        assertEquals(listOf("blocker"), ws.blockersOf("child").map { it.id })
        assertEquals(listOf("unlocked"), ws.blockingFrom("child").map { it.id })
        assertEquals(listOf("peer"), ws.relatedTo("child").map { it.id })
        assertEquals(listOf("child"), ws.relatedTo("peer").map { it.id })

        val facts = Board(ws, Instant.parse("2026-10-05T12:00:00Z"), ZoneOffset.UTC).facts("child")!!
        assertNull(facts.ownDeadlinePoint)
        assertNull(facts.ownOpensPoint)
        assertTrue(facts.deadlineInherited)
        assertTrue(facts.opensInherited)
        assertEquals(LocalDate.of(2026, 10, 20), facts.deadlinePoint?.displayDate())
        assertEquals(LocalDate.of(2026, 10, 10), facts.opensPoint?.displayDate())
    }

    @Test fun `archiving a project hides its tree until it is picked`() {
        val ws = Workspace(
            projects = listOf(
                Project("p_house", "Home", status = ProjectStatus.ARCHIVED),
                Project("p_garden", "Garden", parent_id = "p_house"),
                Project("p_work", "Work"),
                Project("p_beds", "Beds", parent_id = "p_garden", status = ProjectStatus.ARCHIVED),
            ),
            tasks = listOf(
                Task(id = "t_weeds", title = "Weeds", project_id = "p_garden"),
                Task(id = "t_dug", title = "Dug", project_id = "p_garden", status = TaskStatus.DONE),
                Task(id = "t_mail", title = "Mail", project_id = "p_work"),
            ),
        )
        val board = Board(ws)
        fun shown(query: TaskQuery) = board.listed(query).tasks.map { it.task.id }
        assertEquals(listOf("p_work"), ws.openProjects.map { it.id })
        assertEquals(listOf("p_house"), ws.archivedProjects.map { it.id })
        assertEquals(listOf("t_mail"), shown(READY))
        assertEquals(listOf("t_dug"), shown(READY.copy(show = listOf(QueryShow.Done))))
        assertEquals(1, board.counts.pending)
        for (id in listOf("p_house", "p_garden")) assertEquals(listOf("t_weeds"), shown(READY.projectToggled(id)))
        assertTrue(board.facts("t_weeds")!!.isHidden)
    }
}
