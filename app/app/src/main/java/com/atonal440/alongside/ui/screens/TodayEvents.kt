package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.graphics.toColorInt
import com.atonal440.alongside.domain.TodayEvent
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

/** What is left on Google Calendar today, in one card so the tasks below stay close. A tap opens the event in Google Calendar. */
@Composable
fun TodayEventsCard(events: List<TodayEvent>, stopped: Boolean, modifier: Modifier = Modifier) {
    val c = LocalColors.current
    val links = LocalUriHandler.current
    Surface(modifier.padding(horizontal = 16.dp).fillMaxWidth(), shape = RoundedCornerShape(24.dp), color = c.surface) {
        Column(Modifier.padding(vertical = 6.dp)) {
            if (stopped) {
                Text(
                    "Google Calendar has stopped updating. Connect it again in the web app, under Settings.",
                    style = Type.meta,
                    color = c.urgentFg,
                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
                )
            }
            events.forEach { (event, calendar, time, isNow) ->
                val url = event.url?.takeIf { it.startsWith("https://") }
                Row(
                    Modifier
                        .fillMaxWidth()
                        .then(if (url == null) Modifier.semantics(mergeDescendants = true) {} else Modifier.clickable(onClickLabel = "Open in Google Calendar") { runCatching { links.openUri(url) } })
                        .heightIn(min = 48.dp)
                        .padding(horizontal = 18.dp, vertical = 6.dp)
                        .height(IntrinsicSize.Min),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(Modifier.width(4.dp).fillMaxHeight().clip(CircleShape).background(calendar?.color?.let(::colorOf) ?: c.muted))
                    Column(Modifier.weight(1f)) {
                        Text(event.title, style = Type.label, color = c.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            listOfNotNull(time, "not confirmed".takeIf { event.tentative }, event.location).joinToString(" · "),
                            style = Type.meta,
                            color = c.muted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (isNow) {
                        Text(
                            "Now",
                            style = Type.tag,
                            color = c.onPeachContainer,
                            modifier = Modifier.clip(CircleShape).background(c.peachContainer).padding(horizontal = 10.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }
    }
}

private fun colorOf(hex: String): Color? = runCatching { Color(hex.toColorInt()) }.getOrNull()
