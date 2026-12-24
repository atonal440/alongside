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

    /** A message came up while saving, such as a full phone: it is shown instead of "Added". */
    private var problem = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!vm.settings.value.isConfigured) {
            toast(getString(R.string.share_needs_setup), Toast.LENGTH_LONG)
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
            LaunchedEffect(Unit) { vm.messages.collect { problem = true; toast(it, Toast.LENGTH_LONG) } }
            val board by vm.board.collectAsStateWithLifecycle()
            QuickAddSheet(
                board = board,
                initialProject = null,
                quickAdd = vm.quickAdd,
                onCreate = { d, onCreated ->
                    if (!isFinishing) {
                        problem = false
                        vm.create(d) { id ->
                            if (!problem) toast(getString(R.string.share_added), Toast.LENGTH_SHORT)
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

    private fun toast(text: String, length: Int) = Toast.makeText(this, text, length).show()

    override fun onResume() {
        super.onResume()
        vm.refresh()
    }
}
