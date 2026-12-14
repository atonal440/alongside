package com.atonal440.alongside

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.ApiException
import com.atonal440.alongside.data.sync.CanonicalFile
import com.atonal440.alongside.data.sync.FileSyncStore
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.QueuedOp
import com.atonal440.alongside.data.sync.SyncCursor
import com.atonal440.alongside.data.sync.SyncImage
import com.atonal440.alongside.data.sync.SyncState
import com.atonal440.alongside.data.sync.isDurable
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class SyncStoreTest {
    @get:Rule val temp = TemporaryFolder()

    @Test
    fun `FileSyncStore round-trips state and canonical files atomically`() {
        val store = FileSyncStore(temp.root)
        assertNull(store.loadState())
        assertNull(store.loadCanonical())

        val state = SyncState(
            source = "https://example.com",
            nextId = 2,
            queue = listOf(QueuedOp(1, "c_12345", Intent.Create("t_1", "Test", null, "action"), null, "2026-06-09T12:00:00Z")),
            syncedAtMillis = 12345L,
        )
        store.saveState(state)
        assertEquals(state, store.loadState())

        val canonical = CanonicalFile(
            source = "https://example.com",
            cursor = SyncCursor(1, 5),
            images = listOf(SyncImage("task", "t_1", 1, null, buildJsonObject { put("id", "t_1"); put("title", "Test") })),
        )
        store.saveCanonical(canonical)
        assertEquals(canonical, store.loadCanonical())

        store.clear()
        assertNull(store.loadState())
        assertNull(store.loadCanonical())
    }

    @Test
    fun `FileSyncStore quarantines unreadable json instead of silently losing it`() {
        val dir = temp.root
        File(dir, "sync_state.json").writeText("{not valid json")
        val store = FileSyncStore(dir)
        assertNull(store.loadState())
        assertTrue(File(dir, "sync_state.json.unreadable").exists())
    }

    @Test
    fun `FileSyncStore still reads a queue holding intents older builds wrote`() {
        val dir = temp.root
        // Written by a build that queued waiting-on links and opening dates as their own commands.
        File(dir, "sync_state.json").writeText(
            """{"source":"https://example.com","nextId":3,"queue":[
              {"id":1,"commandId":"c_old001","intent":{"type":"link.block","taskId":"t_aaaaa","blockerId":"t_bbbbb"},"base":null,"createdAt":"2026-06-09T12:00:00Z"},
              {"id":2,"commandId":"c_old002","intent":{"type":"task.availability","taskId":"t_aaaaa","date":"2026-06-12","timezone":"Europe/Paris"},"base":4,"createdAt":"2026-06-09T12:00:00Z"}
            ]}""",
        )
        val state = FileSyncStore(dir).loadState()
        assertEquals(
            listOf(Intent.Block("t_aaaaa", "t_bbbbb"), Intent.SetAvailableFrom("t_aaaaa", "2026-06-12", "Europe/Paris")),
            state?.queue?.map { it.intent },
        )
        assertFalse(File(dir, "sync_state.json.unreadable").exists())
    }

    @Test
    fun `AlongsideApi rejects invalid URLs and classifies durable vs retryable errors`() = runBlocking {
        try {
            AlongsideApi("not a url", "tok").snapshot()
            fail("expected ApiException for invalid URL")
        } catch (e: ApiException) {
            assertEquals(0, e.status)
            assertFalse(e.isDurable())
        }
        assertTrue(ApiException(400, "bad").isDurable())
        assertTrue(ApiException(409, "conflict").isDurable())
        assertTrue(ApiException(422, "invalid").isDurable())
        assertFalse(ApiException(401, "unauth").isDurable())
        assertFalse(ApiException(429, "rate").isDurable())
        assertFalse(ApiException(500, "err").isDurable())
    }
}
