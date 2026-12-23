package com.atonal440.alongside

import android.app.Application
import android.content.Context
import androidx.glance.color.DayNightColorProvider
import androidx.glance.unit.ColorProvider
import com.atonal440.alongside.appearance.ThemeMode
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.ui.theme.Palettes
import com.atonal440.alongside.widget.WidgetColors
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.LocalDate

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class WidgetColorsTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val monday = LocalDate.of(2026, 12, 7)
    private val sunday = LocalDate.of(2026, 12, 13)

    @Test
    fun `widgets take the weekday palette`() {
        assertEquals("sky", WidgetColors.of(context, ThemePrefs(), monday).palette.id)
        assertEquals("lavender", WidgetColors.of(context, ThemePrefs(), sunday).palette.id)
        assertEquals("moss", WidgetColors.of(context, ThemePrefs(cycle = false, fixedId = "moss"), monday).palette.id)
    }

    @Test
    fun `following the phone gives both light and dark values`() {
        val c = WidgetColors.of(context, ThemePrefs(cycle = false, fixedId = "moss"), monday)
        val ground = c.ground as DayNightColorProvider
        assertEquals(Palettes.byId("moss").light.ground, ground.day)
        assertEquals(Palettes.byId("moss").dark.ground, ground.night)
    }

    @Test
    fun `a chosen mode pins both values`() {
        val dark = WidgetColors.of(context, ThemePrefs(mode = ThemeMode.Dark, cycle = false, fixedId = "moss"), monday).ground as DayNightColorProvider
        assertEquals(Palettes.byId("moss").dark.ground, dark.day)
        assertEquals(Palettes.byId("moss").dark.ground, dark.night)
        val light = WidgetColors.of(context, ThemePrefs(mode = ThemeMode.Light, cycle = false, fixedId = "moss"), monday).ground as DayNightColorProvider
        assertEquals(Palettes.byId("moss").light.ground, light.night)
    }

    @Test
    fun `the complete button's check is dark on lime in dark mode`() {
        val c = WidgetColors.of(context, ThemePrefs(cycle = false, fixedId = "moss"), monday)
        assertEquals(Palettes.byId("moss").dark.lime, (c.focusActionBg as DayNightColorProvider).night)
        assertEquals(Palettes.byId("moss").light.ink, (c.focusActionFg as DayNightColorProvider).night)
    }

    @Test
    fun `system colors are resources, so a new wallpaper needs no redraw`() {
        val follow = WidgetColors.of(context, ThemePrefs(systemColors = true), monday)
        assertEquals(ColorProvider(R.color.system_ground), follow.ground)
        val dark = WidgetColors.of(context, ThemePrefs(mode = ThemeMode.Dark, systemColors = true), monday)
        assertEquals(ColorProvider(android.R.color.system_neutral1_900), dark.ground)
    }
}
