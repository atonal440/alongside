package com.atonal440.alongside.data.sync

import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.Task
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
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
)

/** The change cannot be expressed as a command; it is retained as rejected rather than sent. */
class EnvelopeRefused(message: String) : Exception(message)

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
                    put("taskType", intent.taskType)
                    put("project", intent.projectId?.let { pid ->
                        buildJsonObject { put("id", pid); put("expectedRevision", ctx.projectRevision ?: 0) }
                    } ?: JsonNull)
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
    if (intent is Intent.Block) {
        // Legacy op. A link has no row of its own; a base of null means the link has never existed.
        return wrap(buildJsonObject {
            put("kind", "link.add"); put("from", intent.blockerId); put("to", intent.taskId); put("linkType", "blocks")
            put("expectedRevision", op.base)
            put("expectedStructuralRevision", structural)
        })
    }
    if (intent is Intent.AddLink) {
        return wrap(buildJsonObject {
            put("kind", "link.add")
            put("from", intent.canonicalFrom)
            put("to", intent.canonicalTo)
            put("linkType", intent.linkType)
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
                put("taskType", intent.taskType)
                put("project", intent.projectId?.let { pid -> buildJsonObject { put("id", pid); put("expectedRevision", ctx.projectRevision ?: 0) } } ?: JsonNull)
                put("catchUp", intent.catchUp)
                put("schedule", buildJsonObject {
                    put("rrule", intent.rrule)
                    put("dtstart", intent.dtstart)
                    put("timezone", intent.timezone.json())
                })
            })
        })
    }
    val base = op.base ?: throw EnvelopeRefused("This change has no base revision to guard against.")
    if (intent is Intent.RemoveLink) {
        return wrap(buildJsonObject {
            put("kind", "link.remove")
            put("from", intent.canonicalFrom)
            put("to", intent.canonicalTo)
            put("linkType", intent.linkType)
            put("expectedRevision", base)
            put("expectedStructuralRevision", structural)
        })
    }
    if (intent is Intent.SetDutyContent || intent is Intent.SetDutyStatus) {
        val duty = ctx.duty ?: throw EnvelopeRefused("That repeat no longer exists on the server.")
        return wrap(
            when (intent) {
                is Intent.SetDutyStatus -> buildJsonObject {
                    put("kind", "duty.status.set"); put("id", intent.taskId); put("expectedRevision", base)
                    put("status", intent.status)
                }
                is Intent.SetDutyContent -> buildJsonObject {
                    put("kind", "duty.content.set"); put("id", intent.taskId); put("expectedRevision", base)
                    // The command replaces the whole template, so what this edit does not touch is sent as the server has it.
                    put("values", buildJsonObject {
                        put("title", intent.title)
                        put("notes", intent.notes.json())
                        put("kickoffNote", duty.kickoff_note.json())
                        put("taskType", intent.taskType)
                        put("project", duty.project_id?.let { pid -> buildJsonObject { put("id", pid); put("expectedRevision", ctx.projectRevision ?: 0) } } ?: JsonNull)
                        put("catchUp", intent.catchUp)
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
            is Intent.Create, is Intent.CreateDuty, is Intent.SetDutyContent, is Intent.SetDutyStatus -> error("handled above")
            is Intent.AddLink, is Intent.RemoveLink, is Intent.Block -> error("handled above")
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
                put("taskType", intent.taskType)
            }
            is Intent.SetProject -> buildJsonObject {
                put("kind", "task.project.set"); put("id", id); put("expectedRevision", base)
                put("expectedStructuralRevision", structural)
                put("project", intent.projectId?.let { pid ->
                    buildJsonObject { put("id", pid); put("expectedRevision", ctx.projectRevision ?: 0) }
                } ?: JsonNull)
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
            is Intent.SetAvailableFrom -> buildJsonObject {
                put("kind", "task.dates.set"); put("id", id); put("expectedRevision", base)
                put("values", buildJsonObject {
                    put("availableFrom", intent.date?.let { d -> buildJsonObject { put("kind", "date"); put("date", d); put("timezone", intent.timezone) } } ?: JsonNull)
                    put("deadline", row.deadline?.let { text ->
                        runCatching { Json.parseToJsonElement(text) }.getOrNull() ?: throw EnvelopeRefused("The task's deadline couldn't be read, so its opening day wasn't changed.")
                    } ?: JsonNull)
                })
            }
            is Intent.Defer -> buildJsonObject {
                put("kind", "task.defer.set"); put("id", id); put("expectedRevision", base)
                put("defer", buildJsonObject {
                    put("kind", intent.kind)
                    if (intent.kind == "until") put("until", intent.until ?: throw EnvelopeRefused("A nap needs a time to end."))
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
