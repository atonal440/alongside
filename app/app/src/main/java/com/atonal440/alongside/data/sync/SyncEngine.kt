package com.atonal440.alongside.data.sync

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.ApiException
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.LinkType
import com.atonal440.alongside.data.SavedFilter
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.isAlreadySo
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean

sealed interface SyncStatus {
    data object Idle : SyncStatus
    data object Syncing : SyncStatus
    data class Failed(val message: String) : SyncStatus
}

/** The server calls the sync engine makes; [AlongsideApi] is the real one. Errors are [IOException]s. */
interface SyncApi {
    suspend fun snapshot(): JsonObject
    suspend fun delta(cursor: SyncCursor, watermark: SyncCursor?, limit: Int): JsonObject
    /** `POST /api/v2/entity`: the row, its version and the workspace structural revision. */
    suspend fun entity(entity: String, id: String): JsonObject
    suspend fun applyChanges(envelope: JsonObject)
}

/** After this many failed sends of one command the person is told it is not getting through. */
const val ATTEMPTS_CAP = 25
private const val PAGE_LIMIT = 500
/** Bound a pull so a misbehaving server cannot hold the client in an endless continuation. */
private const val MAX_PAGES = 1_000
private const val STRUCTURAL_CONFLICT = "structural_conflict"
private const val REVISION_CONFLICT = "revision_conflict"

/** To the millisecond, as the worker writes `created_at`: what is made here sorts after what synced a moment ago. */
private val STAMP: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

/**
 * The phone's port of the PWA's sync engine (docs/pwa/sync/canonical-workspace.md): local-first,
 * with the same three pieces.
 *
 *  - **Canonical workspace.** What the server last committed, read by snapshot plus fixed-watermark
 *    deltas ([pull]). The only thing a pull writes.
 *  - **Command queue.** Every user write is queued as a guarded v2 command ([commit]) and sent in
 *    order by [flush]. Success drops it; a durable refusal retains it for review; a network error,
 *    5xx, auth or rate-limit failure keeps it queued and stops the flush, so order is preserved.
 *  - **View.** Canonical workspace with the queue replayed on top ([overlay]), republished on every
 *    change. A refused write vanishes from it because it left the queue; an offline write survives
 *    every refresh because its command is replayed.
 *
 * Switching server, token or sample mode calls [reset], which bumps a generation counter; work in
 * flight from the old source checks it before touching state and gives up if it moved.
 */
class SyncEngine(
    private val store: SyncStore,
    private val apiFactory: () -> SyncApi?,
    private val now: () -> Instant = Instant::now,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val lock = Any()
    @Volatile private var generation = 0
    private var loaded = false
    private var source = ""
    private var canonical: CanonicalWorkspace? = null
    /** The stored copy is from a build that kept fewer kinds of entity: show it, and replace it on the next pull. */
    private var canonicalOutdated = false
    private var state = SyncState()
    private var storageWarned = false

    /** Whether the last change to the queue was written to the phone's storage. */
    @Volatile var stored = true
        private set
    private var stuckNoticeFired = false

    private val syncMutex = Mutex()
    private val syncRequested = AtomicBoolean(false)

    private val _workspace = MutableStateFlow(Workspace())
    /** What the screen shows: the canonical workspace with every unconfirmed command replayed. */
    val workspace: StateFlow<Workspace> = _workspace.asStateFlow()

    private val _retained = MutableStateFlow<List<RetainedOp>>(emptyList())
    /** Commands the server refused, kept so they can be retried as new commands or discarded. */
    val retained: StateFlow<List<RetainedOp>> = _retained.asStateFlow()

    private val _syncedAtMillis = MutableStateFlow<Long?>(null)
    val syncedAtMillis: StateFlow<Long?> = _syncedAtMillis.asStateFlow()

    private val _status = MutableStateFlow<SyncStatus>(SyncStatus.Idle)
    val status: StateFlow<SyncStatus> = _status.asStateFlow()

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val messages: SharedFlow<String> = _messages

    val hasPendingWrites: Boolean get() = state.queue.isNotEmpty()

    /** Loads the stored state for [newSource] once. [sample], when given, replaces the canonical copy (sample mode). */
    suspend fun load(newSource: String, sample: Workspace? = null) {
        if (loaded) return
        withContext(io) {
            synchronized(lock) {
                if (loaded) return@withContext
                source = newSource
                val saved = store.loadState()
                if (saved != null && saved.source != newSource) store.clear()
                state = saved?.takeIf { it.source == newSource } ?: SyncState(source = newSource)
                canonical = if (sample != null) canonicalFromWorkspace(sample) else readCanonical(newSource)
                state = state.withStoredLinkEnds(canonical)
                // Landed commands the stored canonical copy already includes (a crash between the two writes).
                // The stored cursor must have moved past the landing cursor: a pull that only saw
                // entities the app drops moves the in-memory cursor without rewriting the file.
                val at = state.landedAt
                val absorbed = canonical?.cursor?.let { c -> at == null || c.epoch != at.epoch || c.sequence > at.sequence } == true
                if (state.landed.isNotEmpty() && absorbed && sample == null) state = state.copy(landed = emptyList(), landedAt = null)
                loaded = true
                publish()
            }
        }
    }

    /**
     * Drops everything stored for the old source; in-flight work from it gives up. [onReset] runs
     * under the same lock, so whatever makes [apiFactory] answer for the new source changes
     * together with the state: no cycle can pair the new server with the old queue.
     */
    suspend fun reset(newSource: String, sample: Workspace? = null, onReset: () -> Unit = {}) = withContext(io) {
        synchronized(lock) {
            generation++
            onReset()
            runCatching { store.clear() }
            source = newSource
            state = SyncState(source = newSource)
            canonical = sample?.let(::canonicalFromWorkspace)
            canonicalOutdated = false
            loaded = true
            _status.value = SyncStatus.Idle
            publish()
        }
    }

    // ---- Writes ------------------------------------------------------------------------------

    /**
     * Queues [intents] in order and shows their effect straight away; sending is [sync]'s job. Each
     * command is guarded by the revision it was made against, predicted from the canonical copy
     * plus the commands ahead of it, so a change made elsewhere meanwhile surfaces as a conflict
     * instead of being overwritten.
     */
    suspend fun commit(intents: List<Intent>) {
        if (intents.isEmpty()) return
        withContext(io) {
            synchronized(lock) {
                state = state.enqueue(intents)
                persistState()
                publish()
            }
        }
    }

    private fun SyncState.enqueue(intents: List<Intent>): SyncState {
        val at = STAMP.format(now())
        return enqueueAt(intents.map { it to at })
    }

    /** Queues each change with the time it was made. */
    private fun SyncState.enqueueAt(changes: List<Pair<Intent, String>>): SyncState =
        changes.fold(this) { s, (made, at) ->
            val ahead = s.landed + s.queue
            val live = withoutDeletedTags(made, canonical) ?: return@fold s
            val intent = withAffected(live, { overlay(canonical?.view, ahead, null).workspace }) { predictBase(canonical, ahead, it) }
            val base = if (intent.creates) null else predictBase(canonical, ahead, intent.writes[0])
            s.copy(nextId = s.nextId + 1, queue = s.queue + QueuedOp(s.nextId, mintId("c"), intent, base, at))
        }

    /** The refused changes as they are shown and decided on: without tags that were deleted since, which are not sent either. */
    private fun undecided(): List<RetainedOp> =
        state.retained.map { r -> r.copy(op = r.op.copy(intent = r.op.intent.strippedOfDeletedTags(canonical))) }

    /**
     * Put refused commands back at the end of the queue as new commands, rebased on the workspace as it is now. [parts],
     * by id, are the parts of an edit to send when that is not all of it; the rest is given up. One that changes nothing
     * is let go, unless one sent before it is about the same thing and may yet be refused: the server refuses to do some things twice, which would hold back what follows.
     */
    suspend fun retryRetained(ids: Collection<Long>, parts: Map<Long, Set<EditPart>> = emptyMap()) = withContext(io) {
        synchronized(lock) { requeue(inSendingOrder(undecided().filter { it.id in ids }), parts, skipDone = true) }
    }

    /**
     * Retries one refused change, with what only waited for it ([retainedGroup]). [parts], when given, are the parts of
     * an edit to send; the rest is given up. Does nothing if another change has to be decided first: the list on
     * screen can be older than this state.
     */
    suspend fun retryRetained(id: Long, parts: Set<EditPart>? = null) = withContext(io) {
        synchronized(lock) {
            val all = undecided()
            val target = all.find { it.id == id } ?: return@withContext
            if (isWaitingBehindRefusal(target, all)) return@withContext
            requeue(retainedGroup(all, target, Decision.RETRY), if (parts == null) emptyMap() else mapOf(id to parts), skipDone = false)
        }
    }

    /** Call with the lock held. They keep the time they were made, so one that is refused again keeps its place in the review. */
    private fun requeue(ops: List<RetainedOp>, parts: Map<Long, Set<EditPart>>, skipDone: Boolean) {
        if (ops.isEmpty()) return
        val ids = ops.mapTo(HashSet()) { it.id }
        val queued = ops.fold(state) { s, r ->
            // As the ones before it leave things, not as they are now.
            val ws = overlay(canonical?.view, s.landed + s.queue, null).workspace
            val intent = parts[r.id]?.let { r.op.intent.narrowedTo(it, ws) } ?: r.op.intent
            val settled = s.queue.none { intent.dependsOnOutcomeOf(it.intent) }
            if (skipDone && settled && isAlreadySo(intent, s.retained, ws)) s else s.enqueueAt(listOf(intent to r.op.createdAt))
        }
        state = queued.copy(retained = queued.retained.filterNot { it.id in ids })
        persistState()
        publish()
    }

    /** Forget one refused change and whatever only makes sense with it ([retainedGroup]). */
    suspend fun discardRetained(id: Long) = withContext(io) {
        synchronized(lock) {
            val all = undecided()
            val target = all.find { it.id == id } ?: return@withContext
            state = state.copy(retained = afterDiscarding(retainedGroup(all, target, Decision.DISCARD), state.retained))
            persistState()
            publish()
        }
    }

    /** Forget refused commands; the screen already shows the server's version. */
    suspend fun discardRetained(ids: Collection<Long>) = withContext(io) {
        synchronized(lock) {
            state = state.copy(retained = state.retained.filterNot { it.id in ids })
            persistState()
            publish()
        }
    }

    // ---- Sync --------------------------------------------------------------------------------

    /**
     * Sends the queue, then brings the canonical copy current. Single-flight: a call made while a
     * cycle is running asks for one more pass and returns once it has been served, so a write
     * queued mid-cycle is still sent.
     */
    suspend fun sync() {
        syncRequested.set(true)
        while (syncRequested.get()) {
            syncMutex.withLock {
                withContext(io) {
                    while (syncRequested.getAndSet(false)) cycle()
                }
            }
        }
    }

    private suspend fun cycle() {
        // Read together with the generation, so the pair always belongs to the same source.
        val (api, gen) = synchronized(lock) { apiFactory() to generation }
        if (api == null) return
        _status.value = SyncStatus.Syncing
        val halt = flush(api, gen)
        if (gen != generation) return
        // No pull while a send is unresolved: a command the server committed but whose reply was lost
        // (a gateway 502 after the write, say) would be absorbed into the canonical copy while still
        // queued, and the revision predicted for the next write would count it twice. Once the flush
        // replays it and the queue is clear, the next cycle pulls.
        val pullError = if (halt != null) null else pull(api, gen)
        if (gen != generation) return
        _status.value = when {
            halt != null -> {
                val waiting = state.queue.size
                SyncStatus.Failed("${halt.message} ${if (waiting == 1) "1 change" else "$waiting changes"} will sync later.")
            }
            pullError != null -> SyncStatus.Failed(pullError)
            else -> SyncStatus.Idle
        }
    }

    private class Halt(val message: String)

    private sealed interface Sent {
        data object Applied : Sent
        class Refused(val status: Int, val code: String?, val message: String, val currentRevision: Long?) : Sent
        /** A tag could not be made because [id] already has its name. */
        class TagExists(val id: String) : Sent
        class Transient(val message: String) : Sent
    }

    /** Sends queued commands in order. Returns why it stopped early, or null once the queue is empty. */
    private suspend fun flush(api: SyncApi, gen: Int): Halt? {
        while (true) {
            val op = synchronized(lock) { if (gen != generation) return null; state.queue.firstOrNull() } ?: return null
            when (val sent = send(api, op, gen)) {
                Sent.Applied -> {
                    // Held in `landed` until a pull has absorbed it, so the view and the revisions
                    // predicted for later writes keep counting it.
                    if (!update(gen, republish = false) { s -> s.copy(queue = s.queue.filterNot { it.id == op.id }, landed = s.landed + op, landedAt = if (s.landed.isEmpty()) canonical?.cursor else s.landedAt) }) return null
                }
                is Sent.TagExists -> {
                    // Another device made this tag first: use that one, here and in everything queued or waiting for review.
                    val merged = update(gen) { s ->
                        fun QueuedOp.merged() = copy(intent = intent.withTagReplaced(op.intent.taskId, sent.id))
                        s.copy(queue = s.queue.filterNot { it.id == op.id }.map { it.merged() }, retained = s.retained.map { it.copy(op = it.op.merged()) })
                    }
                    if (!merged) return null
                }
                is Sent.Refused -> if (!retain(op, sent, gen)) return null
                is Sent.Transient -> {
                    update(gen, republish = false) { s -> s.copy(queue = s.queue.map { if (it.id == op.id) it.copy(attempts = it.attempts + 1) else it }) }
                    if (op.attempts + 1 >= ATTEMPTS_CAP && !stuckNoticeFired) {
                        stuckNoticeFired = true
                        _messages.tryEmit("Some changes aren't syncing — they may need to be redone.")
                    }
                    return Halt(sent.message)
                }
            }
        }
    }

    /**
     * Send one command. The envelope is built once and saved on the op before the first send;
     * every retry resends that exact payload under the same command id, so the server replays the
     * original result instead of applying it twice. Only a structural-guard conflict, which proves
     * nothing was applied, discards it and builds again, once.
     */
    private suspend fun send(api: SyncApi, initial: QueuedOp, gen: Int): Sent {
        var op = initial
        try {
            for (attempt in 0..1) {
                // A previously sent envelope is only trusted if it is still this command's.
                var envelope = if (attempt == 0) op.sent?.takeIf { it.str("commandId") == op.commandId } else null
                if (envelope == null) {
                    envelope = buildFresh(api, op, allowLocalCache = attempt == 0)
                    op = op.copy(sent = envelope)
                    update(gen, republish = false) { s -> s.replace(op) }
                }
                try {
                    api.applyChanges(envelope)
                    return Sent.Applied
                } catch (e: ApiException) {
                    if (e.code != STRUCTURAL_CONFLICT) throw e
                    op = op.copy(sent = null)
                    update(gen, republish = false) { s -> s.replace(op) }
                }
            }
            // Two structural conflicts in a row mean the graph is busy, not that the command is wrong.
            return Sent.Transient("The server is busy.")
        } catch (e: EnvelopeRefused) {
            return Sent.Refused(422, null, e.message.orEmpty(), null)
        } catch (e: ApiException) {
            if (op.intent is Intent.CreateTag && e.existingTag != null) return Sent.TagExists(e.existingTag)
            return if (e.isDurable()) Sent.Refused(e.status, e.code, e.message.orEmpty(), e.currentRevision) else Sent.Transient(e.friendly())
        } catch (e: SyncContractException) {
            return Sent.Transient("The server sent something this app couldn't read.")
        } catch (e: IOException) {
            return Sent.Transient(e.friendly())
        }
    }

    /**
     * Non-structural commands do not send a structuralRevision guard; when the local canonical
     * cache already holds the entity at `op.base`, build the envelope directly and skip the extra
     * `POST /api/v2/entity` round-trip.
     */
    private fun localBuildContext(op: QueuedOp): BuildContext? {
        val intent = op.intent
        if (intent.isStructural) return null
        // These name every field they set, so there is nothing to read.
        if (intent.entity == "project" || intent is Intent.CreateFilter || intent is Intent.DeleteFilter) return BuildContext(null, structuralRevision = 0L, projectRevision = null)
        val base = op.base ?: return null
        val ws = synchronized(lock) { canonical } ?: return null
        val key = identity(intent.entity, intent.taskId)
        val image = ws.images[key] ?: return null
        if (image.revision != base || image.row == null) return null
        return try {
            when (intent.entity) {
                "duty" -> {
                    val duty = AlongsideApi.json.decodeFromJsonElement(Duty.serializer(), image.row)
                    // A content edit names the template's project at the server's current revision, which the cached
                    // copy can be behind (a rename on another device), so that one is read fresh.
                    if (intent is Intent.SetDutyContent && duty.project_id != null) return null
                    BuildContext(null, structuralRevision = 0L, projectRevision = null, duty = duty)
                }
                "tag" -> BuildContext(null, structuralRevision = 0L, projectRevision = null, tag = AlongsideApi.json.decodeFromJsonElement(Tag.serializer(), image.row))
                "filter" -> BuildContext(null, structuralRevision = 0L, projectRevision = null, filter = AlongsideApi.json.decodeFromJsonElement(SavedFilter.serializer(), image.row))
                else -> {
                    val task = AlongsideApi.json.decodeFromJsonElement(Task.serializer(), image.row)
                    BuildContext(task, structuralRevision = 0L, projectRevision = null)
                }
            }
        } catch (_: SerializationException) {
            null
        }
    }

    private suspend fun buildFresh(api: SyncApi, op: QueuedOp, allowLocalCache: Boolean): JsonObject {
        if (allowLocalCache) {
            localBuildContext(op)?.let { return buildEnvelope(op, it) }
        }
        val intent = op.intent
        val target = EntityRead.parse(api.entity(intent.entity, intent.taskId))
        // Ask the server, not the local cache: a project or parent edited on another device since the last pull
        // would otherwise fail this command's guard on it with a revision conflict.
        suspend fun revisionOf(entity: String, id: String?) = id?.let { EntityRead.parse(api.entity(entity, it)).revision }
        val projectRevision = revisionOf("project", if (intent is Intent.SetDutyContent) target.duty?.project_id else intent.projectRef)
        val parentRevision = revisionOf(if (intent.entity == "project") "project" else "task", intent.parentRef)
        return buildEnvelope(op, BuildContext(target.row, target.structuralRevision, projectRevision, target.duty, parentRevision, target.tag, target.filter))
    }

    /** Move a refused command, and the ones behind it that can no longer be sent, out of the queue. */
    private fun retain(op: QueuedOp, refused: Sent.Refused, gen: Int): Boolean {
        val reason = if (refused.code == REVISION_CONFLICT) RetainedReason.Conflict(refused.status, refused.message, refused.currentRevision)
        else RetainedReason.Rejected(refused.status, refused.message)
        val kept = update(gen) { s ->
            var id = s.nextId
            val retained = ArrayList(s.retained)
            retained += RetainedOp(id++, op, reason)
            // Later commands were guarded assuming this one would land. After a refusal those guards no longer mean
            // anything (another device's write could even match one by coincidence and let a delete through), so they
            // wait for an explicit retry.
            val held = heldBehind(op.intent, s.queue.dropWhile { it.id != op.id }.drop(1))
            val why = if (op.intent.creates) "Not sent because what it depends on was rejected." else "Not sent because an earlier change to the same thing was refused."
            held.forEach { retained += RetainedOp(id++, it, RetainedReason.Dependency(op.intent.taskId, why)) }
            val gone = held.mapTo(hashSetOf(op.id)) { it.id }
            val queue = s.queue.filterNot { it.id in gone }
            s.copy(nextId = id, queue = queue, retained = retained)
        }
        if (kept) {
            _messages.tryEmit(
                if (reason is RetainedReason.Conflict) "Couldn't save “${op.intent.describe()}”: it changed somewhere else. It's in Settings."
                else "Couldn't save “${op.intent.describe()}”: ${refused.message} It's in Settings.",
            )
        }
        return kept
    }

    private class PullResult(val next: CanonicalWorkspace, val persist: Boolean)
    private class ResetRequired : Exception()

    /** Returns a message when the pull failed, null when the canonical copy is current. */
    private suspend fun pull(api: SyncApi, gen: Int): String? = try {
        val base = synchronized(lock) { canonical.takeUnless { canonicalOutdated } }
        val result = if (base == null) bootstrap(api) else try {
            catchUp(api, base)
        } catch (e: ResetRequired) {
            bootstrap(api)
        }
        // Warm the decoded view outside the lock so publish() never decodes while holding it.
        runCatching { result.next.view }
        // A bootstrap or a change to something the app keeps is written out; a cursor that only
        // moved past entities it drops is not worth rewriting the file for (a replay is harmless).
        // The generation check, the file write and the swap share the lock `reset` takes, so a pull for
        // the old source can never leave its workspace on disk under the new source's name.
        withContext(io) {
            synchronized(lock) {
                if (gen == generation) {
                    if (result.persist) store.saveCanonical(CanonicalFile(source, result.next.cursor, result.next.images.values.toList(), CANONICAL_FORMAT))
                    canonical = result.next
                    canonicalOutdated = false
                    state = state.copy(landed = emptyList(), landedAt = null, syncedAtMillis = now().toEpochMilli())
                    persistState()
                    publish()
                }
            }
        }
        null
    } catch (e: SyncContractException) {
        e.message
    } catch (e: IOException) {
        e.friendly()
    }

    private suspend fun bootstrap(api: SyncApi): PullResult =
        PullResult(canonicalFromSnapshot(SyncWire.snapshot(api.snapshot())), persist = true)

    /**
     * Delta pages from the stored cursor, staged in memory and applied only as a whole. A reset
     * from the server, a backlog past the page bound or a pull that fails reconciliation falls
     * back to one fresh snapshot ([ResetRequired]); anything else is the caller's to retry.
     */
    private suspend fun catchUp(api: SyncApi, base: CanonicalWorkspace): PullResult {
        val pages = ArrayList<DeltaPage>()
        var cursor = base.cursor
        while (pages.size < MAX_PAGES) {
            val raw = try {
                api.delta(cursor, pages.firstOrNull()?.watermark, PAGE_LIMIT)
            } catch (e: ApiException) {
                if (e.status == 409 && e.syncReset) throw ResetRequired()
                throw e
            }
            val page = SyncWire.delta(raw)
            val first = pages.firstOrNull()
            if (page.from != cursor || (first != null && page.watermark != first.watermark) || page.changes.size > PAGE_LIMIT) {
                throw SyncContractException("The server's reply doesn't match what was asked for.")
            }
            pages += page
            if (!page.hasMore) break
            cursor = page.cursor
        }
        // A backlog past the bound is cheaper to replace than to replay, and replaying again would never converge.
        if (pages.last().hasMore) throw ResetRequired()
        val next = try {
            applyStagedPull(base, pages)
        } catch (e: SyncContractException) {
            throw ResetRequired()
        }
        return PullResult(next, persist = pages.any { it.changes.isNotEmpty() })
    }

    // ---- State -------------------------------------------------------------------------------

    /** Change the state under the lock unless the source changed since [gen]. Returns false if it did. */
    private inline fun update(gen: Int, republish: Boolean = true, change: (SyncState) -> SyncState): Boolean = synchronized(lock) {
        if (gen != generation) return false
        state = change(state)
        persistState()
        if (republish) publish()
        true
    }

    private fun SyncState.replace(op: QueuedOp) = copy(queue = queue.map { if (it.id == op.id) op else it })

    private fun persistState() {
        try {
            store.saveState(state)
            stored = true
        } catch (e: IOException) {
            stored = false
            if (!storageWarned) {
                storageWarned = true
                _messages.tryEmit("Couldn't save changes on this phone. They may be lost if the app closes.")
            }
        }
    }

    /** Recompute what the screen shows from the canonical copy, the landed commands and the queue. */
    private fun publish() {
        val view = canonical?.let { runCatching { it.view }.getOrNull() }
        _workspace.value = overlay(view, state.landed + state.queue, state.syncedAtMillis).workspace
        _retained.value = undecided()
        _syncedAtMillis.value = state.syncedAtMillis
    }

    private fun readCanonical(source: String): CanonicalWorkspace? {
        val file = store.loadCanonical()?.takeIf { it.source == source } ?: return null
        return try {
            val images = file.images.associateBy { it.id }
            if (images.size != file.images.size || findDanglingReference(images.values) != null) return null
            CanonicalWorkspace(file.cursor, images).also { it.view; canonicalOutdated = file.format < CANONICAL_FORMAT }
        } catch (e: SerializationException) {
            null
        }
    }
}

/**
 * Builds before 2026-12-22 queued the removal of a `related` link with its ends in either order and sorted them when
 * reading. The ends are now taken as stored, so sort those that name no link this phone knows of.
 */
internal fun SyncState.withStoredLinkEnds(canonical: CanonicalWorkspace?): SyncState {
    fun fix(op: QueuedOp): QueuedOp {
        val intent = op.intent as? Intent.RemoveLink ?: return op
        if (intent.linkType != LinkType.RELATED || intent.fromId <= intent.toId || canonical?.images?.get(intent.writes[0])?.row != null) return op
        return op.copy(intent = intent.copy(fromId = intent.toId, toId = intent.fromId))
    }
    return copy(queue = queue.map(::fix), landed = landed.map(::fix), retained = retained.map { it.copy(op = fix(it.op)) })
}

/** What `POST /api/v2/entity` says about one entity. */
class EntityRead(val row: Task?, val revision: Long?, val structuralRevision: Long, val duty: Duty? = null, val tag: Tag? = null, val filter: SavedFilter? = null) {
    companion object {
        fun parse(json: JsonObject): EntityRead {
            val structural = json.long("structuralRevision") ?: throw SyncContractException("An entity read has no structural revision.")
            val revision = (json["version"] as? JsonObject)?.long("revision")
            val raw = json["row"] as? JsonObject
            return try {
                when (json.str("entity")) {
                    "duty" -> EntityRead(null, revision, structural, raw?.let { AlongsideApi.json.decodeFromJsonElement(Duty.serializer(), it) })
                    "tag" -> EntityRead(null, revision, structural, tag = raw?.let { AlongsideApi.json.decodeFromJsonElement(Tag.serializer(), it) })
                    "filter" -> EntityRead(null, revision, structural, filter = raw?.let { AlongsideApi.json.decodeFromJsonElement(SavedFilter.serializer(), it) })
                    // Read only for the revision a command names it at.
                    "project" -> EntityRead(null, revision, structural)
                    else -> EntityRead(raw?.let { AlongsideApi.json.decodeFromJsonElement(Task.serializer(), it) }, revision, structural)
                }
            } catch (e: SerializationException) {
                throw SyncContractException("An entity read has an unreadable row.")
            }
        }
    }
}

/**
 * Validation rejections (400/404/409/422) are durable: retrying cannot succeed without the person
 * changing the write. 401/403 (fix credentials), 408/429 (wait it out) and 426 (this build is too
 * old) are recoverable, and so are 5xx and unreadable replies.
 */
fun ApiException.isDurable(): Boolean = status in 400..499 && status !in setOf(401, 403, 408, 426, 429)

fun Throwable.friendly(): String = when (this) {
    is ApiException -> message ?: "Something went wrong."
    is UnknownHostException, is ConnectException -> "Can't reach the server."
    is SocketTimeoutException -> "The server took too long to answer."
    else -> message ?: "Something went wrong."
}
