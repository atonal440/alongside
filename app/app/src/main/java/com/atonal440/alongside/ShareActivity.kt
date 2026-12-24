package com.atonal440.alongside

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.atonal440.alongside.domain.sharedDraft
import com.atonal440.alongside.ui.AppViewModel
import com.atonal440.alongside.ui.screens.QuickAddSheet
import com.atonal440.alongside.ui.setAlongsideContent

/**
 * Alongside in the Android share menu: the new-task sheet, filled in with what was shared. It opens over the app that
 * shared it, apart from [MainActivity], so that saving or closing goes straight back there.
 */
class ShareActivity : ComponentActivity() {
    private val vm: AppViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!vm.settings.value.isConfigured) {
            toast(R.string.share_needs_setup, Toast.LENGTH_LONG)
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            finish()
            return
        }
        enableEdgeToEdge()
        // CharSequence, not String: selected text can arrive styled.
        val draft = sharedDraft(
            text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString(),
            subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString(),
        )
        setAlongsideContent(vm) {
            // The app says some things only once, so they can't go unseen here.
            LaunchedEffect(Unit) { vm.messages.collect { Toast.makeText(this@ShareActivity, it, Toast.LENGTH_LONG).show() } }
            val board by vm.board.collectAsStateWithLifecycle()
            QuickAddSheet(
                board = board,
                initialProject = null,
                quickAdd = vm.quickAdd,
                onCreate = { d, onCreated ->
                    if (!isFinishing) {
                        vm.create(d) { id ->
                            if (vm.repo.stored) toast(R.string.share_added, Toast.LENGTH_SHORT) else toast(R.string.share_not_stored, Toast.LENGTH_LONG)
                            onCreated(id)
                        }
                    }
                },
                onUndoCreate = { vm.delete(it) },
                onCreateProject = { vm.createProject(it) },
                onDismiss = ::finish,
                initialDraft = draft,
            )
        }
    }

    private fun toast(text: Int, length: Int) = Toast.makeText(this, text, length).show()

    override fun onResume() {
        super.onResume()
        vm.refresh()
    }
}
