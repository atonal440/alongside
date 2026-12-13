package com.atonal440.alongside.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.atonal440.alongside.ui.theme.AlongsideColors
import com.atonal440.alongside.ui.theme.AlongsideTheme
import com.atonal440.alongside.ui.theme.DarkPalette
import com.atonal440.alongside.ui.theme.LightPalette
import com.atonal440.alongside.ui.theme.LocalColors
import com.github.takahirom.roborazzi.RobolectricDeviceQualifiers
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Renders the main screens to PNGs on the JVM (Robolectric native graphics, no emulator).
 * Nothing is written unless Roborazzi is asked to: see docs/android/screenshots.md.
 *
 * Output: app/build/screenshots/<theme>/<screen>.png
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = RobolectricDeviceQualifiers.Pixel7Pro + "-night", application = android.app.Application::class)
class ScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private fun render(dir: String, case: ScreenCase, dark: Boolean, palette: AlongsideColors?) {
        rule.setContent {
            AlongsideTheme(darkTheme = dark, expressive = true, paletteOverride = palette) {
                Box(Modifier.fillMaxSize().background(LocalColors.current.ground)) { case.content() }
            }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/$dir/${case.name}.png")
    }

    @Test fun lightScreens() = screenCases.forEach { render("light", it, dark = false, palette = null) }

    @Test fun darkScreens() = screenCases.forEach { render("dark", it, dark = true, palette = null) }

    /**
     * Renders every screen under each palette in the JSON file named by -Palettes / ALONGSIDE_PALETTES:
     * { "monday": { "light": { "peach": "#FF7A38", ... }, "dark": { ... } }, ... }
     * Fields are AlongsideColors property names; unspecified ones keep the built-in value.
     */
    @Test fun palettes() {
        val path = System.getProperty("alongside.palettes") ?: System.getenv("ALONGSIDE_PALETTES")
        assumeTrue("set ALONGSIDE_PALETTES to a palettes JSON file", !path.isNullOrBlank())
        val root = Json.parseToJsonElement(File(path!!).readText()).jsonObject
        for ((name, modes) in root) {
            for ((mode, overrides) in modes.jsonObject) {
                val dark = mode == "dark"
                val palette = (if (dark) DarkPalette else LightPalette).withOverrides(overrides as JsonObject)
                screenCases.forEach { render("palettes/$name-$mode", it, dark, palette) }
            }
        }
    }
}

private fun hex(s: String): Color {
    val h = s.removePrefix("#")
    val v = h.toLong(16)
    return Color(if (h.length <= 6) (0xFF000000 or v).toInt() else v.toInt())
}

private fun AlongsideColors.withOverrides(o: JsonObject): AlongsideColors {
    fun pick(key: String, current: Color) = o[key]?.jsonPrimitive?.content?.let(::hex) ?: current
    return AlongsideColors(
        ink = pick("ink", ink), ground = pick("ground", ground), surface = pick("surface", surface),
        card = pick("card", card), muted = pick("muted", muted), line = pick("line", line),
        soft = pick("soft", soft), surfaceHigh = pick("surfaceHigh", surfaceHigh), nav = pick("nav", nav),
        navPill = pick("navPill", navPill), lavender = pick("lavender", lavender),
        focusBg = pick("focusBg", focusBg), focusAccent = pick("focusAccent", focusAccent),
        peach = pick("peach", peach), onPeach = pick("onPeach", onPeach),
        peachContainer = pick("peachContainer", peachContainer),
        onPeachContainer = pick("onPeachContainer", onPeachContainer), lime = pick("lime", lime),
        limeContainer = pick("limeContainer", limeContainer), onLimeContainer = pick("onLimeContainer", onLimeContainer),
        urgentBg = pick("urgentBg", urgentBg), urgentFg = pick("urgentFg", urgentFg),
        planBg = pick("planBg", planBg), planFg = pick("planFg", planFg), segOff = pick("segOff", segOff),
        divider = pick("divider", divider), chipOnBg = pick("chipOnBg", chipOnBg), chipOnFg = pick("chipOnFg", chipOnFg),
        noteBg = pick("noteBg", noteBg), noteFg = pick("noteFg", noteFg), noteAccent = pick("noteAccent", noteAccent),
        noteMuted = pick("noteMuted", noteMuted), noteRule = pick("noteRule", noteRule),
        scrim = pick("scrim", scrim), isDark = isDark,
    )
}
