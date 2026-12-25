import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';

/// 搜尋結果的文字，把命中的字標亮。
///
/// 後端的全域搜尋會用 `«…»` 把命中的字包起來；沒有這種標記時，改標 [query] 出現的地方。
class HighlightText extends StatelessWidget {
  const HighlightText(this.text, {super.key, this.query = '', this.style, this.maxLines});

  final String text;
  final String query;
  final TextStyle? style;
  final int? maxLines;

  static final _marked = RegExp('«([^»]*)»');

  /// 去掉標記的文字，給讀屏與比對用。
  static String plain(String text) => text.replaceAllMapped(_marked, (m) => m[1]!);

  static List<({String text, bool hit})> split(String text, String query) {
    final word = query.trim();
    final marked = _marked.hasMatch(text);
    if (!marked && word.isEmpty) return [(text: text, hit: false)];
    final pattern = marked ? _marked : RegExp(RegExp.escape(word), caseSensitive: false);
    final parts = <({String text, bool hit})>[];
    var from = 0;
    for (final m in pattern.allMatches(text)) {
      if (m.start > from) parts.add((text: text.substring(from, m.start), hit: false));
      parts.add((text: marked ? m[1]! : m[0]!, hit: true));
      from = m.end;
    }
    if (from < text.length) parts.add((text: text.substring(from), hit: false));
    return parts;
  }

  @override
  Widget build(BuildContext context) {
    final hit = TextStyle(
      backgroundColor: const Color(0xFFF59E0B).withValues(alpha: 0.28),
      fontWeight: FontWeight.w600,
    );
    return Text.rich(
      TextSpan(children: [for (final p in split(text, query)) TextSpan(text: p.text, style: p.hit ? hit : null)]),
      style: style ?? OideaType.body,
      maxLines: maxLines,
      overflow: maxLines == null ? null : TextOverflow.ellipsis,
      semanticsLabel: plain(text),
    );
  }
}
