package com.atonal440.alongside.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atonal440.alongside.R

/**
 * Alongside's expressive palette: deep ink on cool lavender ground, vibrant peach for primary
 * action, lush violet for secondary/focus containment, and electric lime for completion.
 */
@Immutable
data class AlongsideColors(
    val ink: Color,
    val ground: Color,
    val surface: Color,
    val card: Color,
    val muted: Color,
    val line: Color,
    val soft: Color,
    val surfaceHigh: Color,
    val nav: Color,
    val navPill: Color,
    val lavender: Color,
    val focusBg: Color,
    val focusAccent: Color,
    val peach: Color,
    val onPeach: Color,
    val peachContainer: Color,
    val onPeachContainer: Color,
    val lime: Color,
    val limeContainer: Color,
    val onLimeContainer: Color,
    val urgentBg: Color,
    val urgentFg: Color,
    val planBg: Color,
    val planFg: Color,
    val segOff: Color,
    val divider: Color,
    val chipOnBg: Color,
    val chipOnFg: Color,
    val noteBg: Color,
    val noteFg: Color,
    val noteAccent: Color,
    val noteMuted: Color,
    val noteRule: Color,
    val scrim: Color,
    val isDark: Boolean,
)

/** The original lavender and peach colors; the palette used until a theme is chosen. */
val LightPalette = Palettes.default.light
val DarkPalette = Palettes.default.dark

val LocalColors = staticCompositionLocalOf { LightPalette }

/** Which palette is showing, for things drawn in its icon colors (the Alongside mark). */
val LocalThemePalette = staticCompositionLocalOf { Palettes.default }

@OptIn(ExperimentalTextApi::class)
private fun figtree(weight: Int) = Font(
    R.font.figtree,
    FontWeight(weight),
    variationSettings = FontVariation.Settings(FontVariation.weight(weight)),
)

@OptIn(ExperimentalTextApi::class)
private fun bricolage(weight: Int, opsz: Float = 36f) = Font(
    R.font.bricolage_grotesque,
    FontWeight(weight),
    variationSettings = FontVariation.Settings(
        FontVariation.weight(weight),
        FontVariation.Setting("opsz", opsz),
    ),
)

val Figtree = FontFamily(figtree(400), figtree(500), figtree(600), figtree(700))
val Bricolage = FontFamily(bricolage(500, 24f), bricolage(600, 32f), bricolage(700, 42f), bricolage(800, 48f))

/** Type roles used across screens, tuned for expressive hierarchy and optical contrast. */
object Type {
    val heroNumeral = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 34.sp,
        lineHeight = 36.sp,
        letterSpacing = (-0.8).sp,
        fontFeatureSettings = "tnum",
    )
    val display = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 31.sp,
        lineHeight = 34.sp,
        letterSpacing = (-0.6).sp,
    )
    val title = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 32.sp,
        lineHeight = 35.sp,
        letterSpacing = (-0.6).sp,
    )
    val sheetTitle = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 26.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.4).sp,
    )
    val note = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.SemiBold,
        fontSize = 20.sp,
        lineHeight = 26.sp,
        letterSpacing = (-0.2).sp,
    )
    val body = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Medium,
        fontSize = 15.sp,
        lineHeight = 21.sp,
    )
    val rowTitle = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Bold,
        fontSize = 16.sp,
        lineHeight = 21.sp,
        letterSpacing = (-0.1).sp,
    )
    val label = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 16.sp,
    )
    val meta = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Medium,
        fontSize = 12.5.sp,
        lineHeight = 16.sp,
        fontFeatureSettings = "tnum",
    )
    val tag = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Bold,
        fontSize = 12.sp,
        lineHeight = 14.sp,
        fontFeatureSettings = "tnum",
    )
    val section = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Bold,
        fontSize = 12.sp,
        lineHeight = 14.sp,
        letterSpacing = 1.0.sp,
    )
    val button = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Bold,
        fontSize = 15.5.sp,
        lineHeight = 18.sp,
    )
}

private val ExpressiveShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(14.dp),
    medium = RoundedCornerShape(20.dp),
    large = RoundedCornerShape(28.dp),
    extraLarge = RoundedCornerShape(36.dp),
)

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
private val AlongsideTypography: Typography by lazy {
    val base = Typography()
    Typography(
        displayLarge = base.displayLarge.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, letterSpacing = (-1.0).sp),
        displayMedium = base.displayMedium.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, letterSpacing = (-0.8).sp),
        displaySmall = Type.display,
        headlineLarge = Type.title,
        headlineMedium = Type.sheetTitle,
        headlineSmall = base.headlineSmall.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, letterSpacing = (-0.3).sp),
        titleLarge = base.titleLarge.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp),
        titleMedium = Type.rowTitle,
        titleSmall = base.titleSmall.copy(fontFamily = Figtree, fontWeight = FontWeight.Bold),
        bodyLarge = Type.body,
        bodyMedium = base.bodyMedium.copy(fontFamily = Figtree, fontWeight = FontWeight.Medium),
        bodySmall = Type.meta,
        labelLarge = Type.label.copy(fontWeight = FontWeight.Bold),
        labelMedium = Type.tag,
        labelSmall = Type.section,
        displayLargeEmphasized = base.displayLarge.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold, letterSpacing = (-1.2).sp),
        displayMediumEmphasized = base.displayMedium.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold, letterSpacing = (-1.0).sp),
        displaySmallEmphasized = Type.display.copy(fontWeight = FontWeight.ExtraBold),
        headlineLargeEmphasized = Type.title.copy(fontWeight = FontWeight.ExtraBold),
        headlineMediumEmphasized = Type.sheetTitle.copy(fontWeight = FontWeight.ExtraBold),
        headlineSmallEmphasized = base.headlineSmall.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.4).sp),
        titleLargeEmphasized = base.titleLarge.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold),
        titleMediumEmphasized = Type.rowTitle.copy(fontWeight = FontWeight.Bold),
        titleSmallEmphasized = base.titleSmall.copy(fontFamily = Figtree, fontWeight = FontWeight.Bold),
        bodyLargeEmphasized = Type.body.copy(fontWeight = FontWeight.SemiBold),
        bodyMediumEmphasized = base.bodyMedium.copy(fontFamily = Figtree, fontWeight = FontWeight.SemiBold),
        bodySmallEmphasized = Type.meta.copy(fontWeight = FontWeight.SemiBold),
        labelLargeEmphasized = Type.button,
        labelMediumEmphasized = Type.tag,
        labelSmallEmphasized = Type.section,
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun AlongsideTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    themePalette: ThemePalette = Palettes.default,
    expressive: Boolean = true,
    /** Overrides the built-in palette; used by screenshot tests to try alternatives. */
    paletteOverride: AlongsideColors? = null,
    content: @Composable () -> Unit,
) {
    val palette = androidx.compose.runtime.remember(darkTheme, themePalette, paletteOverride) {
        paletteOverride?.copy(isDark = darkTheme) ?: themePalette.colors(darkTheme)
    }
    val onSecondaryDark = themePalette.light.ink
    val scheme = androidx.compose.runtime.remember(darkTheme, palette, onSecondaryDark) {
        if (darkTheme) {
            darkColorScheme(
                primary = palette.peach,
                onPrimary = palette.onPeach,
                primaryContainer = palette.peachContainer,
                onPrimaryContainer = palette.onPeachContainer,
                secondary = palette.focusAccent,
                onSecondary = onSecondaryDark,
                secondaryContainer = palette.lavender,
                onSecondaryContainer = palette.ink,
                tertiary = palette.lime,
                onTertiary = Color(0xFF1A2900),
                tertiaryContainer = palette.limeContainer,
                onTertiaryContainer = palette.onLimeContainer,
                error = Color(0xFFFFB4A8),
                onError = Color(0xFF5E1610),
                errorContainer = palette.urgentBg,
                onErrorContainer = palette.urgentFg,
                background = palette.ground,
                onBackground = palette.ink,
                surface = palette.surface,
                onSurface = palette.ink,
                surfaceVariant = palette.soft,
                onSurfaceVariant = palette.muted,
                surfaceContainerLowest = palette.ground,
                surfaceContainerLow = palette.surface,
                surfaceContainer = palette.card,
                surfaceContainerHigh = palette.soft,
                surfaceContainerHighest = palette.surfaceHigh,
                inverseSurface = palette.ink,
                inverseOnSurface = palette.ground,
                inversePrimary = palette.lime,
                outline = palette.line,
                outlineVariant = palette.divider,
                scrim = palette.scrim,
            )
        } else {
            lightColorScheme(
                primary = palette.peach,
                onPrimary = palette.onPeach,
                primaryContainer = palette.peachContainer,
                onPrimaryContainer = palette.onPeachContainer,
                secondary = palette.focusAccent,
                onSecondary = Color(0xFFFFFFFF),
                secondaryContainer = palette.lavender,
                onSecondaryContainer = palette.ink,
                tertiary = lerp(palette.lime, palette.ink, 0.55f),
                onTertiary = Color(0xFFFFFFFF),
                tertiaryContainer = palette.limeContainer,
                onTertiaryContainer = palette.onLimeContainer,
                error = palette.urgentFg,
                onError = Color(0xFFFFFFFF),
                errorContainer = palette.urgentBg,
                onErrorContainer = palette.urgentFg,
                background = palette.ground,
                onBackground = palette.ink,
                surface = palette.surface,
                onSurface = palette.ink,
                surfaceVariant = palette.soft,
                onSurfaceVariant = palette.muted,
                surfaceContainerLowest = palette.card,
                surfaceContainerLow = palette.surface,
                surfaceContainer = palette.soft,
                surfaceContainerHigh = palette.surfaceHigh,
                surfaceContainerHighest = palette.lavender,
                inverseSurface = palette.ink,
                inverseOnSurface = palette.surface,
                inversePrimary = palette.lime,
                outline = palette.line,
                outlineVariant = palette.divider,
                scrim = palette.scrim,
            )
        }
    }
    CompositionLocalProvider(LocalColors provides palette, LocalThemePalette provides themePalette) {
        if (expressive) {
            MaterialExpressiveTheme(
                colorScheme = scheme,
                typography = AlongsideTypography,
                shapes = ExpressiveShapes,
                motionScheme = MotionScheme.expressive(),
                content = content,
            )
        } else {
            MaterialTheme(
                colorScheme = scheme,
                typography = AlongsideTypography,
                shapes = ExpressiveShapes,
                content = content,
            )
        }
    }
}
