package com.atonal440.alongside.ui

import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.atonal440.alongside.appearance.ThemeMode
import com.atonal440.alongside.appearance.rememberToday
import com.atonal440.alongside.ui.theme.AlongsideTheme

/** Shows [content] in the palette and light or dark mode chosen in Settings. */
fun ComponentActivity.setAlongsideContent(vm: AppViewModel, content: @Composable () -> Unit) = setContent {
    val theme by vm.theme.collectAsStateWithLifecycle()
    val today by rememberToday()
    val dark = when (theme.mode) {
        ThemeMode.Light -> false
        ThemeMode.Dark -> true
        ThemeMode.System -> isSystemInDarkTheme()
    }
    // The bars follow the chosen mode, not just the phone's, so their icons stay readable.
    DisposableEffect(dark) {
        val bars = if (dark) SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        else SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
        onDispose { }
    }
    // A new wallpaper restarts the activity, which reads the phone's colors again.
    val palette = remember(theme, today) { theme.palette(this, today) }
    AlongsideTheme(darkTheme = dark, themePalette = palette, content = content)
}
