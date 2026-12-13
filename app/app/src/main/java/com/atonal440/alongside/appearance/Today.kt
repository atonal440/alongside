package com.atonal440.alongside.appearance

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import com.atonal440.alongside.domain.Clock
import java.time.LocalDate
import kotlinx.coroutines.delay

/** Today's date, kept current while the app is open so the weekday palette changes at midnight. */
@Composable
fun rememberToday(): State<LocalDate> {
    val today = remember { mutableStateOf(Clock.today()) }
    LaunchedEffect(Unit) {
        while (true) {
            today.value = Clock.today()
            delay(60_000)
        }
    }
    return today
}
