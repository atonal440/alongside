package com.atonal440.alongside.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atonal440.alongside.domain.ExtractedLink
import com.atonal440.alongside.domain.MarkdownBlock
import com.atonal440.alongside.domain.MarkdownInline
import com.atonal440.alongside.domain.extractLinks
import com.atonal440.alongside.domain.isSafeUrl
import com.atonal440.alongside.domain.parseMarkdown
import com.atonal440.alongside.ui.theme.Bricolage
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MarkdownText(
    markdown: String,
    modifier: Modifier = Modifier,
    textColor: Color = LocalColors.current.ink,
    mutedColor: Color = LocalColors.current.muted,
    linkColor: Color = LocalColors.current.focusAccent,
    codeBg: Color = LocalColors.current.soft,
    quoteBarColor: Color = LocalColors.current.focusAccent,
    baseStyle: TextStyle = Type.body,
    showLinkChips: Boolean = true,
) {
    val c = LocalColors.current
    val uriHandler = LocalUriHandler.current
    val blocks = remember(markdown) { parseMarkdown(markdown) }
    val links = remember(markdown) { extractLinks(blocks) }

    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (blocks.isNotEmpty()) {
            SelectionContainer {
                MarkdownBlockList(
                    blocks = blocks,
                    textColor = textColor,
                    mutedColor = mutedColor,
                    linkColor = linkColor,
                    codeBg = codeBg,
                    quoteBarColor = quoteBarColor,
                    baseStyle = baseStyle,
                    uriHandler = uriHandler,
                )
            }
        }
        if (showLinkChips && links.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                links.forEach { link ->
                    LinkChip(
                        link = link,
                        containerColor = c.soft,
                        contentColor = c.ink,
                        mutedColor = c.muted,
                        borderColor = c.line.copy(alpha = 0.6f),
                        accentColor = linkColor,
                        onClick = { openUrlSafe(uriHandler, link.url) },
                    )
                }
            }
        }
    }
}

@Composable
private fun MarkdownBlockList(
    blocks: List<MarkdownBlock>,
    textColor: Color,
    mutedColor: Color,
    linkColor: Color,
    codeBg: Color,
    quoteBarColor: Color,
    baseStyle: TextStyle,
    uriHandler: UriHandler,
) {
    val c = LocalColors.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.Heading -> {
                    val style = headingStyle(block.level, baseStyle)
                    Text(
                        text = buildInlineString(block.inlines, style, linkColor, codeBg, uriHandler),
                        style = style,
                        color = textColor,
                    )
                }
                is MarkdownBlock.Paragraph -> {
                    Text(
                        text = buildInlineString(block.inlines, baseStyle, linkColor, codeBg, uriHandler),
                        style = baseStyle,
                        color = textColor,
                    )
                }
                is MarkdownBlock.BulletItem -> {
                    val itemStyle = if (block.checked == true) {
                        baseStyle.copy(textDecoration = TextDecoration.LineThrough)
                    } else {
                        baseStyle
                    }
                    val itemColor = if (block.checked == true) mutedColor else textColor
                    Row(
                        modifier = Modifier.padding(start = (block.indent * 16).dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        if (block.checked != null) {
                            Box(
                                Modifier
                                    .padding(top = 2.dp)
                                    .size(18.dp)
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(if (block.checked) c.lime else Color.Transparent)
                                    .border(
                                        width = 1.75.dp,
                                        color = if (block.checked) Color(0xFF1C1736) else mutedColor.copy(alpha = 0.7f),
                                        shape = RoundedCornerShape(6.dp),
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (block.checked) {
                                    Icon(AppIcons.Check, null, Modifier.size(12.dp), tint = Color(0xFF1C1736))
                                }
                            }
                        } else {
                            Box(
                                Modifier
                                    .padding(top = 8.dp, start = 4.dp)
                                    .size(5.5.dp)
                                    .clip(CircleShape)
                                    .background(mutedColor),
                            )
                        }
                        Text(
                            text = buildInlineString(block.inlines, itemStyle, linkColor, codeBg, uriHandler),
                            style = itemStyle,
                            color = itemColor,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
                is MarkdownBlock.OrderedItem -> {
                    Row(
                        modifier = Modifier.padding(start = (block.indent * 16).dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Text(
                            text = "${block.number}.",
                            style = baseStyle.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"),
                            color = mutedColor,
                        )
                        Text(
                            text = buildInlineString(block.inlines, baseStyle, linkColor, codeBg, uriHandler),
                            style = baseStyle,
                            color = textColor,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
                is MarkdownBlock.Quote -> {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(codeBg.copy(alpha = 0.55f))
                            .drawBehind {
                                drawRoundRect(
                                    color = quoteBarColor,
                                    topLeft = Offset(0f, 6.dp.toPx()),
                                    size = Size(3.5.dp.toPx(), (size.height - 12.dp.toPx()).coerceAtLeast(0f)),
                                    cornerRadius = CornerRadius(2.dp.toPx(), 2.dp.toPx()),
                                )
                            }
                            .padding(start = 14.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
                    ) {
                        MarkdownBlockList(
                            blocks = block.blocks,
                            textColor = textColor.copy(alpha = 0.92f),
                            mutedColor = mutedColor,
                            linkColor = linkColor,
                            codeBg = codeBg,
                            quoteBarColor = quoteBarColor,
                            baseStyle = baseStyle,
                            uriHandler = uriHandler,
                        )
                    }
                }
                is MarkdownBlock.CodeBlock -> {
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = codeBg,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            block.language?.let { lang ->
                                Text(lang.uppercase(), style = Type.section, color = mutedColor)
                            }
                            Text(
                                text = block.code,
                                style = baseStyle.copy(
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 13.sp,
                                    lineHeight = 19.sp,
                                ),
                                color = textColor,
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                            )
                        }
                    }
                }
                MarkdownBlock.Divider -> {
                    Spacer(Modifier.height(2.dp))
                    HorizontalDivider(color = c.divider, thickness = 1.dp)
                    Spacer(Modifier.height(2.dp))
                }
            }
        }
    }
}

@Composable
private fun LinkChip(
    link: ExtractedLink,
    containerColor: Color,
    contentColor: Color,
    mutedColor: Color,
    borderColor: Color,
    accentColor: Color,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(14.dp),
        color = containerColor,
        contentColor = contentColor,
        border = BorderStroke(1.dp, borderColor),
        modifier = Modifier.widthIn(max = 280.dp),
    ) {
        Row(
            Modifier.padding(horizontal = 11.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            Icon(AppIcons.Link, null, Modifier.size(14.dp), tint = accentColor)
            Column(Modifier.weight(1f, fill = false)) {
                Text(
                    text = link.label,
                    style = Type.label.copy(fontSize = 13.sp, lineHeight = 16.sp),
                    color = contentColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!link.label.contains(link.displayHost, ignoreCase = true)) {
                    Text(
                        text = link.displayHost,
                        style = Type.meta.copy(fontSize = 11.sp, lineHeight = 13.sp),
                        color = mutedColor,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Icon(AppIcons.ExternalLink, null, Modifier.size(13.dp), tint = mutedColor)
        }
    }
}

private fun headingStyle(level: Int, base: TextStyle): TextStyle = when (level) {
    1 -> base.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold, fontSize = 21.sp, lineHeight = 26.sp)
    2 -> base.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, fontSize = 18.5.sp, lineHeight = 23.sp)
    3 -> base.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, fontSize = 16.5.sp, lineHeight = 21.sp)
    else -> base.copy(fontWeight = FontWeight.Bold, fontSize = 15.sp, lineHeight = 20.sp)
}

private fun buildInlineString(
    inlines: List<MarkdownInline>,
    baseStyle: TextStyle,
    linkColor: Color,
    codeBg: Color,
    uriHandler: UriHandler,
): AnnotatedString = buildAnnotatedString {
    fun AnnotatedString.Builder.appendList(nodes: List<MarkdownInline>) {
        for (node in nodes) {
            when (node) {
                is MarkdownInline.Text -> append(node.text)
                is MarkdownInline.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                    appendList(node.children)
                }
                is MarkdownInline.Italic -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                    appendList(node.children)
                }
                is MarkdownInline.Strike -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) {
                    appendList(node.children)
                }
                is MarkdownInline.Code -> withStyle(
                    SpanStyle(
                        fontFamily = FontFamily.Monospace,
                        background = codeBg,
                        fontSize = if (baseStyle.fontSize.isSp) baseStyle.fontSize * 0.9f else 13.5.sp,
                    ),
                ) {
                    append(node.code)
                }
                is MarkdownInline.Link -> {
                    val annotation = LinkAnnotation.Url(
                        url = node.url,
                        styles = TextLinkStyles(
                            style = SpanStyle(
                                color = linkColor,
                                fontWeight = FontWeight.SemiBold,
                                textDecoration = TextDecoration.Underline,
                            ),
                        ),
                        linkInteractionListener = { openUrlSafe(uriHandler, node.url) },
                    )
                    withLink(annotation) {
                        appendList(node.label)
                    }
                }
                MarkdownInline.LineBreak -> append('\n')
            }
        }
    }
    appendList(inlines)
}

private fun openUrlSafe(uriHandler: UriHandler, url: String) {
    if (!isSafeUrl(url)) return
    runCatching { uriHandler.openUri(url) }
}
