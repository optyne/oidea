import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:go_router/go_router.dart';
import 'package:markdown/markdown.dart' as md;
import 'package:url_launcher/url_launcher.dart';

import '../../core/theme/app_theme.dart';
import '../../features/chat/models/chat_link.dart';
import '../../features/mentions/mention_markup.dart';

/// 訊息與評論的內文：Markdown，加上提及、頻道名稱與網址。
///
/// 規則以「打字聊天」為準，跟一般 Markdown 文件不同：單一換行就是換行、
/// 「10~12」不會變成刪除線、標題不放大、不自動載入外部圖片。
class MessageBody extends StatelessWidget {
  const MessageBody({
    super.key,
    required this.content,
    this.baseStyle,
    this.selectable = false,
    this.myId,
    this.channels = const {},
    this.onUserTap,
    this.onChannelTap,
  });

  final String content;
  final TextStyle? baseStyle;
  final bool selectable;

  /// 提到這個人（或所有人）時用比較醒目的底色。
  final String? myId;

  /// 頻道名稱 → 頻道 id。文字裡的 `#名稱` 有對到才變成連結。
  final Map<String, String> channels;

  /// 點了提及。參數是使用者 id；舊式的 `@帳號` 沒有 id，給的是 `@帳號`。
  final ValueChanged<String>? onUserTap;
  final ValueChanged<String>? onChannelTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final style = (baseStyle ?? const TextStyle(fontSize: OideaFontSize.size15, height: 1.5))
        .copyWith(color: baseStyle?.color ?? theme.colorScheme.onSurface);
    final codeBackground = theme.colorScheme.onSurface.withValues(alpha: 0.07);
    final heading = style.copyWith(fontWeight: FontWeight.w700);
    return MarkdownBody(
      data: _escapeHtmlBlocks(content),
      selectable: selectable,
      softLineBreak: true,
      onTapLink: (_, href, __) => openMessageLink(context, href),
      sizedImageBuilder: (image) => Text(image.alt?.isNotEmpty ?? false ? image.alt! : '${image.uri}', style: style),
      styleSheet: MarkdownStyleSheet.fromTheme(theme).copyWith(
        p: style,
        a: style.copyWith(color: OideaTokens.accent),
        listBullet: style,
        h1: heading,
        h2: heading,
        h3: heading,
        h4: heading,
        h5: heading,
        h6: heading,
        blockSpacing: OideaSpace.space15,
        blockquote: style.copyWith(color: style.color?.withValues(alpha: 0.75)),
        blockquotePadding: const EdgeInsets.only(left: OideaSpace.space3),
        blockquoteDecoration: BoxDecoration(
          border: Border(left: BorderSide(color: theme.colorScheme.onSurface.withValues(alpha: 0.2), width: 3)),
        ),
        code: style.copyWith(
          fontFamily: 'monospace',
          fontSize: (style.fontSize ?? OideaFontSize.size15) - 1,
          backgroundColor: codeBackground,
        ),
        codeblockDecoration: BoxDecoration(color: codeBackground, borderRadius: OideaRadius.mdAll),
      ),
      extensionSet: md.ExtensionSet(
        md.ExtensionSet.gitHubFlavored.blockSyntaxes,
        [
          _MentionSyntax(),
          _UrlSyntax(),
          _EmailSyntax(),
          _UsernameSyntax(),
          if (channels.isNotEmpty) _ChannelSyntax(channels),
          md.InlineHtmlSyntax(),
          _StrikethroughSyntax(),
        ],
      ),
      builders: {
        'mention': _ChipBuilder(
          onTap: onUserTap,
          styleFor: (target) => target == myId || target == mentionAllId
              ? const TextStyle(
                  color: Color(0xFFB45309),
                  fontWeight: FontWeight.w600,
                  backgroundColor: Color(0x33F59E0B),
                )
              : const TextStyle(
                  color: OideaTokens.accent,
                  fontWeight: FontWeight.w600,
                  backgroundColor: Color(0x1F4F46E5),
                ),
        ),
        'channel': _ChipBuilder(
          onTap: onChannelTap,
          styleFor: (_) => const TextStyle(color: OideaTokens.accent, fontWeight: FontWeight.w600),
        ),
      },
    );
  }
}

/// 開啟訊息裡的連結。指到這個 App 自己的聊天連結就在原地跳過去，其他開新分頁。
void openMessageLink(BuildContext context, String? href) {
  final uri = href == null ? null : Uri.tryParse(href);
  if (uri == null || !const {'http', 'https', 'mailto'}.contains(uri.scheme)) return;
  final isThisApp = kIsWeb && uri.scheme != 'mailto' && uri.origin == Uri.base.origin;
  if (isThisApp && parseChatLink(uri.fragment) != null) {
    context.go(uri.fragment);
  } else {
    launchUrl(uri, mode: LaunchMode.externalApplication);
  }
}

/// 行首是 `<` 時 Markdown 會當成 HTML 區塊，整段不顯示；程式碼區塊以外一律跳脫。
String _escapeHtmlBlocks(String content) {
  if (!content.contains('<')) return content;
  final fence = RegExp(r'^ {0,3}(```|~~~)');
  final html = RegExp(r'^ {0,3}<');
  var inCode = false;
  return content.split('\n').map((line) {
    if (fence.hasMatch(line)) inCode = !inCode;
    return !inCode && html.hasMatch(line) ? line.replaceFirst('<', r'\<') : line;
  }).join('\n');
}

/// 前一個字是英數字或斜線時不算（網址、電子郵件中間的那一段）。
/// 舊版 Safari 不支援往回看的正規式，所以自己檢查。
abstract class _WordStartSyntax extends md.InlineSyntax {
  _WordStartSyntax(super.pattern, {super.startCharacter, super.caseSensitive});

  static final _insideWord = RegExp(r'[A-Za-z0-9_/]');

  @override
  bool tryMatch(md.InlineParser parser, [int? startMatchPos]) {
    final at = startMatchPos ?? parser.pos;
    if (at > 0 && _insideWord.hasMatch(parser.source[at - 1])) return false;
    return super.tryMatch(parser, startMatchPos);
  }
}

class _MentionSyntax extends md.InlineSyntax {
  _MentionSyntax() : super(mentionPattern.pattern, startCharacter: 0x40);

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    parser.addNode(md.Element.text('mention', '@${match[1]}')..attributes['target'] = match[2]!);
    return true;
  }
}

/// 舊式的 `@帳號`。
class _UsernameSyntax extends _WordStartSyntax {
  _UsernameSyntax() : super(r'@([A-Za-z0-9_]{2,32})', startCharacter: 0x40);

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    parser.addNode(md.Element.text('mention', match[0]!)..attributes['target'] = match[0]!);
    return true;
  }
}

/// `#頻道名稱`，只認得真的有的頻道；名稱長的先比對。
class _ChannelSyntax extends _WordStartSyntax {
  _ChannelSyntax(this._channels) : super('#(${_names(_channels)})', startCharacter: 0x23);

  final Map<String, String> _channels;

  static String _names(Map<String, String> channels) =>
      (channels.keys.toList()..sort((a, b) => b.length.compareTo(a.length))).map(RegExp.escape).join('|');

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    parser.addNode(md.Element.text('channel', match[0]!)..attributes['target'] = _channels[match[1]]!);
    return true;
  }
}

/// 網址。只收網址用得到的英文字元，後面直接接中文或標點也不會吃進去。
class _UrlSyntax extends _WordStartSyntax {
  _UrlSyntax() : super(r"(?:https?://|www\.)[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+", caseSensitive: false);

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    var url = match[0]!.replaceFirst(RegExp(r"[?!.,:;*_~'\[]+$"), '');
    // 整個網址包在括號裡時，最後的右括號不是網址的一部分。
    while (url.endsWith(')') && ')'.allMatches(url).length > '('.allMatches(url).length) {
      url = url.substring(0, url.length - 1);
    }
    final href = url.toLowerCase().startsWith('www.') ? 'https://$url' : url;
    parser.addNode(
      Uri.tryParse(href)?.host.contains(RegExp(r'[A-Za-z0-9]')) ?? false
          ? (md.Element.text('a', url)..attributes['href'] = href)
          : md.Text(url),
    );
    parser.consume(url.length);
    return false;
  }
}

class _EmailSyntax extends _WordStartSyntax {
  _EmailSyntax() : super(r'[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+');

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    parser.addNode(md.Element.text('a', match[0]!)..attributes['href'] = 'mailto:${match[0]}');
    return true;
  }
}

/// 刪除線要兩個 `~`。GitHub 的規則一個就算，「10~12 或 3~5」會整段被劃掉。
class _StrikethroughSyntax extends md.InlineSyntax {
  _StrikethroughSyntax() : super(r'~~(?=\S)([^~\n]*[^~\s])~~', startCharacter: 0x7E);

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    parser.addNode(md.Element('del', parser.document.parseInline(match[1]!)));
    return true;
  }
}

class _ChipBuilder extends MarkdownElementBuilder {
  _ChipBuilder({required this.onTap, required this.styleFor});

  final ValueChanged<String>? onTap;
  final TextStyle Function(String target) styleFor;

  @override
  Widget visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    final target = element.attributes['target'] ?? '';
    final tap = onTap;
    return Text.rich(TextSpan(
      text: element.textContent,
      style: (parentStyle ?? const TextStyle()).merge(styleFor(target)),
      recognizer: tap == null ? null : (TapGestureRecognizer()..onTap = () => tap(target)),
    ));
  }
}
