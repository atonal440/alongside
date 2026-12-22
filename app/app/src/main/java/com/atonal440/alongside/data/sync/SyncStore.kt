package com.atonal440.alongside.data.sync

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.Workspace
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.io.IOException

/** The canonical workspace on disk: derived cache, so anything unreadable just reads as a miss. */
@Serializable
data class CanonicalFile(val source: String, val cursor: SyncCursor, val images: List<SyncImage>, val format: Int = 1)

/** The two files the sync engine owns. Writes are atomic per file and throw [IOException] on failure. */
interface SyncStore {
    fun loadState(): SyncState?
    fun saveState(state: SyncState)
    fun loadCanonical(): CanonicalFile?
    fun saveCanonical(file: CanonicalFile)
    fun clear()
}

class FileSyncStore(private val dir: File) : SyncStore {
    private val stateFile = File(dir, "sync_state.json")
    private val canonicalFile = File(dir, "canonical.json")

    override fun loadState(): SyncState? = read(stateFile) { text ->
        AlongsideApi.json.decodeFromJsonElement(SyncState.serializer(), upgradeLegacyIntents(AlongsideApi.json.parseToJsonElement(text)))
    }

    override fun saveState(state: SyncState) = writeAtomically(stateFile, AlongsideApi.json.encodeToString(SyncState.serializer(), state))

    override fun loadCanonical(): CanonicalFile? = read(canonicalFile) { AlongsideApi.json.decodeFromString<CanonicalFile>(it) }

    override fun saveCanonical(file: CanonicalFile) =
        writeAtomically(canonicalFile, AlongsideApi.json.encodeToString(CanonicalFile.serializer(), file))

    override fun clear() {
        stateFile.delete()
        canonicalFile.delete()
    }

    /** An unreadable file is set aside (not deleted) so a bug can't silently eat the queue. */
    private fun <T> read(file: File, decode: (String) -> T): T? {
        if (!file.exists()) return null
        return try {
            decode(file.readText())
        } catch (e: Exception) {
            file.renameTo(File(dir, file.name + ".unreadable"))
            null
        }
    }

    /** Write to a sibling temp file, then rename over the target, so a reader never sees half a file. */
    private fun writeAtomically(target: File, text: String) {
        val temp = File(dir, target.name + ".tmp")
        temp.writeText(text)
        if (!temp.renameTo(target)) {
            target.delete()
            if (!temp.renameTo(target)) throw IOException("Couldn't write ${target.name}.")
        }
    }
}

/**
 * Rewrites intents an older build may have saved into ones this build still knows, so a queued or
 * retained op from before an upgrade does not make the whole state file unreadable. Both retired
 * intents map onto a current one that sends the same server command.
 *  - `link.block` (blockerId holds taskId back) is `link.add` of a `blocks` link.
 *  - `task.availability` (a local date in a zone, or null) is `task.dates` setting only availability.
 */
internal fun upgradeLegacyIntents(state: JsonElement): JsonElement {
    fun upgradeIntent(intent: JsonObject): JsonObject {
        val taskId = intent["taskId"] ?: return intent
        return when (intent.str("type")) {
            "link.block" -> buildJsonObject {
                put("type", "link.add"); put("taskId", taskId)
                put("fromId", intent["blockerId"] ?: return intent); put("toId", taskId); put("linkType", "blocks")
            }
            "task.availability" -> buildJsonObject {
                put("type", "task.dates"); put("taskId", taskId); put("setAvailableFrom", true)
                val date = intent.str("date")
                val point = date?.let { d ->
                    // A zoneless entry would otherwise leave the legacy shape and make the whole file unreadable.
                    buildJsonObject { put("kind", "date"); put("date", d); put("timezone", intent["timezone"] ?: JsonPrimitive("UTC")) }.toString()
                }
                put("availableFrom", point)
            }
            else -> intent
        }
    }
    fun upgradeOp(op: JsonElement): JsonElement {
        val obj = op as? JsonObject ?: return op
        val intent = obj["intent"] as? JsonObject ?: return op
        return JsonObject(obj + ("intent" to upgradeIntent(intent)))
    }
    val root = state as? JsonObject ?: return state
    fun ops(key: String, each: (JsonElement) -> JsonElement): Pair<String, JsonElement>? =
        (root[key] as? JsonArray)?.let { key to JsonArray(it.map(each)) }
    val upgraded = listOfNotNull(
        ops("queue", ::upgradeOp),
        ops("landed", ::upgradeOp),
        ops("retained") { r -> (r as? JsonObject)?.let { o -> o["op"]?.let { JsonObject(o + ("op" to upgradeOp(it))) } } ?: r },
    )
    return JsonObject(root + upgraded)
}

/** For tests and as a stand-in before the app has a files directory. */
class MemorySyncStore : SyncStore {
    var state: SyncState? = null
    var canonical: CanonicalFile? = null
    override fun loadState() = state
    override fun saveState(state: SyncState) { this.state = state }
    override fun loadCanonical() = canonical
    override fun saveCanonical(file: CanonicalFile) { canonical = file }
    override fun clear() { state = null; canonical = null }
}

/**
 * The sample workspace as canonical images (revision 1 each), so sample mode runs through the
 * same overlay and queue as a real server. It is rebuilt on every start and never stored.
 */
fun canonicalFromWorkspace(ws: Workspace): CanonicalWorkspace {
    val json = AlongsideApi.json
    val images = ArrayList<SyncImage>()
    ws.projects.mapTo(images) { SyncImage("project", it.id, 1, row = json.encodeToJsonElement(it).jsonObject) }
    ws.duties.mapTo(images) { SyncImage("duty", it.id, 1, row = json.encodeToJsonElement(it).jsonObject) }
    ws.tasks.mapTo(images) { SyncImage("task", it.id, 1, row = json.encodeToJsonElement(it).jsonObject) }
    ws.tags.mapTo(images) { SyncImage("tag", it.id, 1, row = json.encodeToJsonElement(it).jsonObject) }
    ws.filters.mapTo(images) { SyncImage("filter", it.id, 1, row = json.encodeToJsonElement(it).jsonObject) }
    ws.links.mapTo(images) { SyncImage("link", linkKey(it.from_task_id, it.to_task_id, it.link_type), 1, row = json.encodeToJsonElement(it).jsonObject) }
    return CanonicalWorkspace(SyncCursor(1, 1), images.associateBy { it.id })
}
