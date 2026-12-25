import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import 'mention_markup.dart';

/// 正在打的 `@…`：從 [start]（`@` 的位置）到游標。
typedef MentionQuery = ({int start, String text});

/// 可以提及的文字框內容。
///
/// 畫面上看到的是 `@名稱`，要送出的寫法是 `@[名稱](id)`，用 [markup] 讀寫。
class MentionTextController extends TextEditingController {
  MentionTextController({String? markup}) {
    if (markup != null) this.markup = markup;
  }

  /// 畫面上的名稱 → 使用者 id。
  final Map<String, String> _ids = {};

  /// 送給後端的內容。挑過的人後來被刪改成別的字，就只是一般文字。
  String get markup {
    final pattern = _pattern;
    if (pattern == null) return text;
    return text.replaceAllMapped(pattern, (m) => mentionMarkup(m[1]!, _ids[m[1]]!));
  }

  /// 載入既有的內容（編輯訊息），游標放最後。
  set markup(String content) {
    _ids.clear();
    final shown = content.replaceAllMapped(mentionPattern, (m) => '@${_register(m[1]!, m[2]!)}');
    value = TextEditingValue(text: shown, selection: TextSelection.collapsed(offset: shown.length));
  }

  /// 名稱長的先比對，「王小」才不會搶走「王小明」。
  RegExp? get _pattern {
    if (_ids.isEmpty) return null;
    final names = _ids.keys.toList()..sort((a, b) => b.length.compareTo(a.length));
    return RegExp('@(${names.map(RegExp.escape).join('|')})');
  }

  /// 同名的人要分得出來：後加的那個名稱後面補上帳號。
  String _register(String name, String id, {String? username}) {
    final base = name.replaceAll(RegExp(r'[\[\]]'), '').trim();
    var label = base.isEmpty ? '成員' : base;
    for (var i = 2; _ids[label] != null && _ids[label] != id; i++) {
      label = i == 2 && username != null && username.isNotEmpty ? '$base($username)' : '$base($i)';
    }
    _ids[label] = id;
    return label;
  }

  /// 游標前面是不是正在打 `@…`。選字中的部分還沒確定，不算進去。
  MentionQuery? get query {
    final caret = selection.isValid && selection.isCollapsed ? selection.baseOffset : -1;
    if (caret <= 0 || caret > text.length) return null;
    final composing = value.composing;
    final end = value.isComposingRangeValid && composing.start < caret ? composing.start : caret;
    final start = text.lastIndexOf('@', caret - 1);
    if (start < 0 || end <= start) return null;
    // 前面緊接英數字的是電子郵件，不是提及。
    if (start > 0 && RegExp(r'[A-Za-z0-9_.]').hasMatch(text[start - 1])) return null;
    final typed = text.substring(start + 1, end);
    return typed.contains(RegExp(r'\s')) ? null : (start: start, text: typed);
  }

  /// 把正在打的 `@…` 換成選到的人。
  void pick(MentionQuery query, {required String id, required String name, String? username}) {
    final caret = selection.baseOffset.clamp(query.start, text.length);
    final inserted = '@${_register(name, id, username: username)} ';
    value = TextEditingValue(
      text: text.replaceRange(query.start, caret, inserted),
      selection: TextSelection.collapsed(offset: query.start + inserted.length),
    );
  }

  /// 在游標的位置插入文字（表情、換行），有選取就取代掉。
  void insert(String inserted) => value = valueWith(inserted);

  /// [insert] 之後的樣子。
  TextEditingValue valueWith(String inserted) {
    final range = selection.isValid ? selection : TextSelection.collapsed(offset: text.length);
    return TextEditingValue(
      text: text.replaceRange(range.start, range.end, inserted),
      selection: TextSelection.collapsed(offset: range.start + inserted.length),
    );
  }

  @override
  void clear() {
    _ids.clear();
    super.clear();
  }

  @override
  TextSpan buildTextSpan({required BuildContext context, TextStyle? style, required bool withComposing}) {
    final mentions = _pattern?.allMatches(text).toList() ?? const <RegExpMatch>[];
    if (mentions.isEmpty) return super.buildTextSpan(context: context, style: style, withComposing: withComposing);

    // 提及上色，同時留住輸入法選字中的底線。
    final composing = withComposing && value.isComposingRangeValid ? value.composing : TextRange.empty;
    final cuts = {
      0,
      text.length,
      for (final m in mentions) ...[m.start, m.end],
      if (composing.isValid) ...[composing.start, composing.end],
    }.toList()
      ..sort();
    const mentionStyle = TextStyle(color: OideaTokens.accent, fontWeight: FontWeight.w600);
    const composingStyle = TextStyle(decoration: TextDecoration.underline);
    TextStyle? styleAt(int at) {
      final isMention = mentions.any((m) => m.start <= at && at < m.end);
      final isComposing = composing.isValid && composing.start <= at && at < composing.end;
      if (isMention) return isComposing ? mentionStyle.merge(composingStyle) : mentionStyle;
      return isComposing ? composingStyle : null;
    }

    return TextSpan(
      style: style,
      children: [
        for (var i = 0; i + 1 < cuts.length; i++)
          TextSpan(text: text.substring(cuts[i], cuts[i + 1]), style: styleAt(cuts[i])),
      ],
    );
  }
}
