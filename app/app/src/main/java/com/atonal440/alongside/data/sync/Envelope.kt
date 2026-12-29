package com.atonal440.alongside.data.sync

import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.ProjectStatus
import com.atonal440.alongside.data.SavedFilter
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.domain.StoredQuery
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.readStoredQuery
import com.atonal440.alongside.domain.toJson
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What the server said about the target right before sending: its row, and the aggregate revision. */
class BuildContext(
    /** Current server row of the task the intent writes (null when it does not exist, as before a create). */
    val row: Task?,
    val structuralRevision: Long,
    /** Current revision of the project a task is being moved into (or a series names), when relevant. */
    val projectRevision: Long?,
    /** Current server row of the duty the intent writes, for the intents whose target is a duty. */
    val duty: Duty? = null,
    /** Current revision of the parent task or project the intent names, when relevant. */
    val parentRevision: Long? = null,
    /** Current server row of the tag the intent writes, for the intents whose target is a tag. */
    val tag: Tag? = null,
    /** Current server row of the saved filter the intent writes, for the intents whose target is one. */
    val filter: SavedFilter? = null,
)

/** The change cannot be expressed as a command; it is retained as rejected rather than sent. */
class EnvelopeRefused(message: String) : Exception(message)

/** What a routine gives each task it makes. What is left out the server keeps as it is. */
private fun JsonObjectBuilder.putPlanning(priority: Priority?, setEstimate: Boolean, estimateMinutes: Int?, tagIds: List<String>?) {
    priority?.let { put("priority", it.wireValue) }
    if (setEstimate) put("estimateMinutes", estimateMinutes)
    tagIds?.let { ids -> put("tagIds", buildJsonArray { ids.forEach { add(it) } }) }
}

/** An empty list is left out, which every version of the worker reads the same way. */
private fun JsonObjectBuilder.putAffected(rows: List<AffectedRow>) {
    if (rows.isEmpty()) return
    put("affected", buildJsonArray { rows.forEach { add(buildJsonObject { put("entity", it.entity); put("id", it.id); put("expectedRevision", it.expectedRevision) }) } })
}

private fun String?.json() = this?.let { JsonPrimitive(it) } ?: JsonNull

/**
 * Turns a queued intent into the server's command envelope (`POST /api/v2/changes`), filling in
 * the guards at send time: the revision it was made against (`op.base`, the conflict signal), the
 * current aggregate revision (a graph change elsewhere should not fail an unrelated create) and,
 * for commands that replace several fields at once, the current row. Port of
 * `pwa/src/sync/envelope.ts`.
 */
fun buildEnvelope(op: QueuedOp, ctx: BuildContext): JsonObject {
    val intent = op.intent
    val structural = ctx.structuralRevision
    fun wrap(vararg commands: JsonObject) = buildJsonObject {
        put("contractVersion", 2)
        put("commandId", op.commandId)
        put("actor", "user")
        if (commands.size > 1) put("expectedStructuralRevision", structural)
        put("commands", buildJsonArray { commands.forEach(::add) })
    }
    fun project(id: String?) = id?.let { buildJsonObject { put("id", it); put("expectedRevision", ctx.projectRevision ?: 0) } } ?: JsonNull
    fun parent(id: String?) = id?.let { buildJsonObject { put("id", it); put("expectedRevision", ctx.parentRevision ?: 0) } } ?: JsonNull
    fun position(at: Double?) = at?.let(::JsonPrimitive) ?: JsonNull
    if (intent is Intent.Create) {
        val commands = buildList {
            add(buildJsonObject {
                put("kind", "task.create")
                put("id", intent.taskId)
                put("expectedRevision", JsonNull)
                put("expectedStructuralRevision", structural)
                put("values", buildJsonObject {
                    put("title", intent.title)
                    put("notes", intent.notes.json())
                    put("kickoffNote", intent.kickoffNote.json())
                    put("taskType", intent.taskType.wireValue)
                    // A step takes its project from its parent.
                    put("project", project(intent.projectRef))
                    if (intent.parentId != null) {
                        put("parent", parent(intent.parentId))
                        put("position", position(intent.position))
                    }
                })
            })
            if (intent.dueDate != null) {
                add(buildJsonObject {
                    put("kind", "task.due.set")
                    put("id", intent.taskId)
                    put("expectedRevision", 1)
                    put("values", buildJsonObject {
                        put("dueDate", intent.dueDate.json())
                        put("dueAllDay", intent.dueAllDay?.let(::JsonPrimitive) ?: JsonNull)
                    })
                })
            }
            if (intent.availableFrom != null) {
                val point = runCatching { Json.parseToJsonElement(intent.availableFrom) }.getOrNull()
                    ?: throw EnvelopeRefused("The opening date couldn't be read.")
                add(buildJsonObject {
                    put("kind", "task.dates.set")
                    put("id", intent.taskId)
                    put("expectedRevision", 1)
                    put("values", buildJsonObject {
                        put("availableFrom", point)
                        put("deadline", JsonNull)
                    })
                })
            }
            for (blockerId in intent.waitingOn.distinct()) {
                add(buildJsonObject {
                    put("kind", "link.add")
                    put("from", blockerId)
                    put("to", intent.taskId)
                    put("linkType", "blocks")
                    put("expectedRevision", JsonNull)
                    put("expectedStructuralRevision", structural)
                })
            }
        }
        return wrap(*commands.toTypedArray())
    }
    if (intent is Intent.AddLink) {
        return wrap(buildJsonObject {
            put("kind", "link.add")
            put("from", intent.canonicalFrom)
            put("to", intent.canonicalTo)
            put("linkType", intent.linkType.wireValue)
            put("expectedRevision", op.base)
            put("expectedStructuralRevision", structural)
        })
    }
    if (intent is Intent.CreateDuty) {
        // Standalone: its structural guard rides on the command, not the envelope.
        return wrap(buildJsonObject {
            put("kind", "duty.create")
            put("id", intent.taskId)
            put("expectedRevision", JsonNull)
            put("expectedStructuralRevision", structural)
            put("values", buildJsonObject {
                put("title", intent.title)
                put("notes", intent.notes.json())
                put("kickoffNote", intent.kickoffNote.json())
                put("taskType", intent.taskType.wireValue)
                put("project", project(intent.projectId))
                put("catchUp", intent.catchUp.wireValue)
                put("schedule", buildJsonObject {
                    put("rrule", intent.rrule)
                    put("dtstart", intent.dtstart)
                    put("timezone", intent.timezone.json())
                })
                putPlanning(intent.priority, intent.setEstimate, intent.estimateMinutes, intent.tagIds)
                putSet(intent.steps, intent.leadDays)
            })
        })
    }
    if (intent is Intent.CreateTag) {
        return wrap(buildJsonObject {
            put("kind", "tag.create"); put("id", intent.taskId); put("expectedRevision", JsonNull)
            put("expectedStructuralRevision", structural)
            put("values", buildJsonObject { put("title", intent.title); put("position", JsonNull) })
        })
    }
    fun filterSet(id: String, revision: Long?, title: String, at: Double?, query: TaskQuery) = wrap(buildJsonObject {
        put("kind", "filter.set"); put("id", id); put("expectedRevision", revision)
        put("values", buildJsonObject { put("title", title); put("position", position(at)); put("query", query.toJson()) })
    })
    if (intent is Intent.CreateFilter) return filterSet(intent.taskId, null, intent.title, intent.position, intent.query)
    if (intent is Intent.CreateProject) {
        return wrap(buildJsonObject {
            put("kind", "project.create")
            put("id", intent.taskId)
            put("expectedRevision", JsonNull)
            put("expectedStructuralRevision", structural)
            put("values", buildJsonObject {
                put("title", intent.title)
                put("parent", parent(intent.parentId))
                put("position", position(intent.position))
            })
        })
    }
    val base = op.base ?: throw EnvelopeRefused("This change has no base revision to guard against.")
    if (intent is Intent.RemoveLink) {
        return wrap(buildJsonObject {
            put("kind", "link.remove")
            put("from", intent.fromId)
            put("to", intent.toId)
            put("linkType", intent.linkType.wireValue)
            put("expectedRevision", base)
            put("expectedStructuralRevision", structural)
        })
    }
    if (intent is Intent.DeleteFilter) {
        return wrap(buildJsonObject { put("kind", "filter.delete"); put("id", intent.taskId); put("expectedRevision", base) })
    }
    if (intent is Intent.EditFilter) {
        val filter = ctx.filter ?: throw EnvelopeRefused("That saved filter no longer exists on the server.")
        // The command replaces all three. A query from a newer app can't be sent back as it is, so then the edit is refused.
        val query = intent.query ?: (readStoredQuery(filter.query_json) as? StoredQuery.Read)?.query
            ?: throw EnvelopeRefused("This version of the app can't read that filter, so it wasn't changed. Update the app first.")
        return filterSet(intent.taskId, base, intent.title ?: filter.title, intent.position ?: filter.position, query)
    }
    if (intent is Intent.RenameTag) {
        val tag = ctx.tag ?: throw EnvelopeRefused("That tag no longer exists on the server.")
        return wrap(buildJsonObject {
            put("kind", "tag.content.set"); put("id", intent.taskId); put("expectedRevision", base)
            put("values", buildJsonObject { put("title", intent.title); put("position", tag.position) })
        })
    }
    if (intent is Intent.DeleteTag) {
        return wrap(buildJsonObject {
            put("kind", "tag.delete"); put("id", intent.taskId); put("expectedRevision", base)
            put("expectedStructuralRevision", structural)
            put("affected", buildJsonArray {
                intent.affected.forEach { row ->
                    add(buildJsonObject { put("entity", row.entity); put("id", row.id); put("expectedRevision", row.expectedRevision) })
                }
            })
        })
    }
    if (intent.entity == "project") {
        return wrap(buildJsonObject {
            fun target(kind: String) { put("kind", kind); put("id", intent.taskId); put("expectedRevision", base) }
            when (intent) {
                is Intent.RenameProject -> { target("project.content.set"); put("values", buildJsonObject { put("title", intent.title) }) }
                is Intent.SetProjectStatus -> target(if (intent.status == ProjectStatus.ARCHIVED) "project.archive" else "project.reopen")
                is Intent.SetProjectParent -> {
                    target("project.parent.set")
                    put("expectedStructuralRevision", structural)
                    put("parent", parent(intent.parentId))
                    put("position", position(intent.position))
                }
                is Intent.DeleteProject -> { target("project.delete"); put("expectedStructuralRevision", structural); putAffected(intent.affected) }
                else -> error("not a project intent")
            }
        })
    }
    if (intent is Intent.SetDutyContent || intent is Intent.SetDutyStatus || intent is Intent.SetDutyNext || intent is Intent.StartDuty) {
        val duty = ctx.duty ?: throw EnvelopeRefused("That repeat no longer exists on the server.")
        return wrap(
            when (intent) {
                is Intent.SetDutyStatus -> buildJsonObject {
                    put("kind", "duty.status.set"); put("id", intent.taskId); put("expectedRevision", base)
                    put("status", intent.status.wireValue)
                }
                is Intent.SetDutyNext -> buildJsonObject {
                    put("kind", "duty.next.set"); put("id", intent.taskId); put("expectedRevision", base)
                    put("notBefore", intent.notBefore)
                }
                is Intent.StartDuty -> buildJsonObject {
                    put("kind", "duty.occurrence.start"); put("id", intent.taskId); put("expectedRevision", base)
                    put("occurrenceAt", intent.occurrenceAt); put("taskId", intent.madeId)
                }
                is Intent.SetDutyContent -> buildJsonObject {
                    put("kind", "duty.content.set"); put("id", intent.taskId); put("expectedRevision", base)
                    // The command replaces the whole template, so what this edit does not touch is sent as the server has it.
                    put("values", buildJsonObject {
                        put("title", intent.title)
                        put("notes", intent.notes.json())
                        put("kickoffNote", duty.kickoff_note.json())
                        put("taskType", intent.taskType.wireValue)
                        put("project", project(duty.project_id))
                        put("catchUp", intent.catchUp.wireValue)
                        putPlanning(intent.priority, intent.setEstimate, intent.estimateMinutes, intent.tagIds)
                        putSet(intent.steps, intent.leadDays)
                    })
                }
                else -> error("handled above")
            },
        )
    }
    val row = ctx.row ?: throw EnvelopeRefused("That task no longer exists on the server.")
    val id = intent.taskId
    return wrap(
        when (intent) {
            is Intent.Create, is Intent.CreateDuty, is Intent.SetDutyContent, is Intent.SetDutyStatus, is Intent.SetDutyNext, is Intent.StartDuty -> error("handled above")
            is Intent.AddLink, is Intent.RemoveLink, is Intent.CreateTag, is Intent.RenameTag, is Intent.DeleteTag -> error("handled above")
            is Intent.CreateFilter, is Intent.EditFilter, is Intent.DeleteFilter -> error("handled above")
            is Intent.CreateProject, is Intent.RenameProject, is Intent.SetProjectParent, is Intent.SetProjectStatus, is Intent.DeleteProject -> error("handled above")
            is Intent.SetContent -> buildJsonObject {
                put("kind", "task.content.set"); put("id", id); put("expectedRevision", base)
                put("values", buildJsonObject {
                    put("title", intent.title ?: row.title)
                    put("notes", (if (intent.setNotes) intent.notes else row.notes).json())
                    put("kickoffNote", (if (intent.setKickoffNote) intent.kickoffNote else row.kickoff_note).json())
                    put("sessionLog", (if (intent.setSessionLog) intent.sessionLog else row.session_log).json())
                })
            }
            is Intent.SetType -> buildJsonObject {
                put("kind", "task.type.set"); put("id", id); put("expectedRevision", base)
                put("taskType", intent.taskType.wireValue)
            }
            is Intent.SetPriority -> buildJsonObject {
                put("kind", "task.priority.set"); put("id", id); put("expectedRevision", base)
                put("priority", intent.priority.wireValue)
            }
            is Intent.SetEstimate -> buildJsonObject {
                put("kind", "task.estimate.set"); put("id", id); put("expectedRevision", base)
                put("estimateMinutes", intent.estimateMinutes)
            }
            is Intent.SetTags -> buildJsonObject {
                put("kind", "task.tags.set"); put("id", id); put("expectedRevision", base)
                put("tagIds", buildJsonArray { intent.apply(row, row.updated_at).tagIds.forEach { add(it) } })
            }
            is Intent.SetProject -> buildJsonObject {
                put("kind", "task.project.set"); put("id", id); put("expectedRevision", base)
                put("expectedStructuralRevision", structural)
                put("project", project(intent.projectId))
                putAffected(intent.affected)
            }
            is Intent.SetParent -> buildJsonObject {
                put("kind", "task.parent.set"); put("id", id); put("expectedRevision", base)
                put("expectedStructuralRevision", structural)
                put("parent", parent(intent.parentId))
                put("position", position(intent.position.takeIf { intent.parentId != null }))
            }
            is Intent.SetDue -> buildJsonObject {
                put("kind", "task.due.set"); put("id", id); put("expectedRevision", base)
                put("values", buildJsonObject {
                    put("dueDate", intent.dueDate.json())
                    put("dueAllDay", intent.dueAllDay?.let(::JsonPrimitive) ?: JsonNull)
                })
            }
            is Intent.SetDates -> buildJsonObject {
                fun parsePointOrNull(raw: String?, errorMessage: String) = raw?.let { text ->
                    runCatching { Json.parseToJsonElement(text) }.getOrNull() ?: throw EnvelopeRefused(errorMessage)
                } ?: JsonNull
                put("kind", "task.dates.set"); put("id", id); put("expectedRevision", base)
                put("values", buildJsonObject {
                    put(
                        "availableFrom",
                        if (intent.setAvailableFrom) {
                            parsePointOrNull(intent.availableFrom, "The opening date couldn't be read.")
                        } else {
                            parsePointOrNull(row.available_from, "The task's opening date couldn't be read, so its dates weren't changed.")
                        },
                    )
                    put(
                        "deadline",
                        if (intent.setDeadline) {
                            parsePointOrNull(intent.deadline, "The deadline couldn't be read.")
                        } else {
                            parsePointOrNull(row.deadline, "The task's deadline couldn't be read, so its dates weren't changed.")
                        },
                    )
                })
            }
            is Intent.Defer -> buildJsonObject {
                put("kind", "task.defer.set"); put("id", id); put("expectedRevision", base)
                put("defer", buildJsonObject {
                    put("kind", intent.kind.wireValue)
                    if (intent.kind == com.atonal440.alongside.data.DeferKind.UNTIL) {
                        put("until", intent.until ?: throw EnvelopeRefused("A nap needs a time to end."))
                    }
                })
            }
            is Intent.Focus -> buildJsonObject {
                put("kind", "task.focus.set"); put("id", id); put("expectedRevision", base)
                put("focusedUntil", intent.focusedUntil.json())
            }
            is Intent.Reopen -> buildJsonObject { put("kind", "task.reopen"); put("id", id); put("expectedRevision", base) }
            is Intent.Complete -> buildJsonObject {
                put("kind", "task.complete"); put("id", id); put("expectedRevision", base)
                put("expectedStructuralRevision", structural)
                put("successor", JsonNull)
            }
            is Intent.Delete -> buildJsonObject {
                put("kind", "task.delete"); put("id", id); put("expectedRevision", base)
                put("expectedStructuralRevision", structural)
            }
        },
    )
}

/** A series' steps and early days, left out when they are not part of the change. */
private fun JsonObjectBuilder.putSet(steps: List<DutyStep>?, leadDays: Int?) {
    steps?.let { put("steps", JsonArray(it.map(DutyStep::toJson))) }
    leadDays?.let { put("leadDays", it) }
}
