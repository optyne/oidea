import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../../core/platform/physical_keyboard.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/ime_guard.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../chat/models/chat_models.dart';
import '../../mention_markup.dart';
import '../../mention_text_controller.dart';

const _everyone = ChatUser(id: mentionAllId, displayName: mentionAllName);

/// 多行輸入框，打 `@` 會跳出名單。聊天、討論串、編輯訊息、任務評論共用。
///
/// 電腦上 Enter 送出、Shift+Enter 換行；手機的螢幕鍵盤沒有 Shift，Enter 就是換行。
/// 用輸入法選字時的按鍵一律留給輸入法，不會把打到一半的字送出去。
class MentionInput extends StatefulWidget {
  const MentionInput({
    super.key,
    required this.controller,
    this.candidates = const [],
    this.allowEveryone = false,
    this.focusNode,
    this.autofocus = false,
    this.maxLines = 8,
    this.style,
    this.decoration = const InputDecoration(),
    this.onSubmit,
    this.onEscape,
  });

  final MentionTextController controller;

  /// 可以提及的人（不含自己）。
  final List<ChatUser> candidates;

  /// 名單裡要不要有「所有人」。
  final bool allowEveryone;
  final FocusNode? focusNode;
  final bool autofocus;
  final int maxLines;
  final TextStyle? style;
  final InputDecoration decoration;
  final VoidCallback? onSubmit;
  final VoidCallback? onEscape;

  @override
  State<MentionInput> createState() => _MentionInputState();
}

class _MentionInputState extends State<MentionInput> {
  static const _maxOptions = 8;
  static const _rowHeight = 40.0;

  FocusNode? _ownFocus;
  FocusNode get _focus => widget.focusNode ?? (_ownFocus ??= FocusNode());

  final _link = LayerLink();
  final _popup = OverlayPortalController();
  List<ChatUser> _options = const [];
  int _selected = 0;

  /// 按 Esc 關掉名單後，同一個 `@` 不再跳出來。
  int? _dismissedAt;
  late ImeGuard _ime;

  @override
  void initState() {
    super.initState();
    _listen();
  }

  void _listen() {
    _focus
      ..onKeyEvent = _onKey
      ..addListener(_refresh);
    widget.controller.addListener(_refresh);
    _ime = ImeGuard(widget.controller);
  }

  void _unlisten(MentionInput from) {
    (from.focusNode ?? _ownFocus)
      ?..onKeyEvent = null
      ..removeListener(_refresh);
    from.controller.removeListener(_refresh);
    _ime.dispose();
  }

  @override
  void didUpdateWidget(MentionInput old) {
    super.didUpdateWidget(old);
    if (old.controller != widget.controller || old.focusNode != widget.focusNode) {
      _unlisten(old);
      _listen();
    }
    // 名單晚一點才載入好：正在打的 `@…` 要跟著更新。
    if (!listEquals(old.candidates, widget.candidates)) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _refresh());
    }
  }

  @override
  void dispose() {
    _unlisten(widget);
    _ownFocus?.dispose();
    super.dispose();
  }

  // ── 名單 ──

  void _refresh() {
    if (!mounted) return;
    final query = _focus.hasFocus ? widget.controller.query : null;
    if (query?.start != _dismissedAt) _dismissedAt = null;
    final options = query == null || _dismissedAt != null ? const <ChatUser>[] : _match(query.text);
    if (listEquals(options, _options)) return;
    setState(() {
      _options = options;
      _selected = 0;
    });
    options.isEmpty ? _popup.hide() : _popup.show();
  }

  List<ChatUser> _match(String typed) {
    final text = typed.toLowerCase();
    bool starts(ChatUser u) => u.displayName.toLowerCase().startsWith(text) || u.username.toLowerCase().startsWith(text);
    bool contains(ChatUser u) => u.displayName.toLowerCase().contains(text) || u.username.toLowerCase().contains(text);
    final everyone = widget.allowEveryone &&
        [mentionAllName, 'all', 'everyone', 'channel', 'here'].any((word) => word.startsWith(text));
    final people = [
      ...widget.candidates.where(starts),
      ...widget.candidates.where((u) => !starts(u) && contains(u)),
    ];
    // 「所有人」放最後，才不會一個 Enter 就吵到全公司。
    return [...people.take(everyone ? _maxOptions - 1 : _maxOptions), if (everyone) _everyone];
  }

  void _pick(ChatUser user) {
    final query = widget.controller.query;
    if (query != null) {
      widget.controller.pick(query, id: user.id, name: user.displayName, username: user.username);
    }
    _focus.requestFocus();
  }

  void _dismiss() {
    _dismissedAt = widget.controller.query?.start;
    _refresh();
  }

  // ── 按鍵 ──

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    if (_ime.owns(event)) return KeyEventResult.skipRemainingHandlers;

    final key = event.logicalKey;
    final keyboard = HardwareKeyboard.instance;
    final isEnter = ImeGuard.isEnter(key);

    if (_options.isNotEmpty && !keyboard.isShiftPressed) {
      if (isEnter || key == LogicalKeyboardKey.tab) {
        if (event is KeyDownEvent) _pick(_options[_selected]);
        return KeyEventResult.handled;
      }
      final step = key == LogicalKeyboardKey.arrowDown ? 1 : (key == LogicalKeyboardKey.arrowUp ? -1 : 0);
      if (step != 0) {
        setState(() => _selected = (_selected + step) % _options.length);
        return KeyEventResult.handled;
      }
      if (key == LogicalKeyboardKey.escape) {
        _dismiss();
        return KeyEventResult.handled;
      }
    }

    if (key == LogicalKeyboardKey.escape && widget.onEscape != null) {
      widget.onEscape!();
      return KeyEventResult.handled;
    }
    if (!isEnter) return KeyEventResult.ignored;
    if (keyboard.isShiftPressed) {
      _insert('\n');
      return KeyEventResult.handled;
    }
    final send = widget.onSubmit;
    if (send == null || !(hasPhysicalKeyboard || keyboard.isControlPressed || keyboard.isMetaPressed)) {
      return KeyEventResult.ignored;
    }
    if (event is KeyDownEvent) send(); // 按住不放不會一直送
    return KeyEventResult.handled;
  }

  /// 走文字框自己的更新流程，游標才會跟著捲到看得見的地方。
  void _insert(String text) {
    final value = widget.controller.valueWith(text);
    final editable = _focus.context?.findAncestorStateOfType<EditableTextState>();
    if (editable == null) {
      widget.controller.value = value;
    } else {
      editable.userUpdateTextEditingValue(value, SelectionChangedCause.keyboard);
    }
  }

  // ── 畫面 ──

  Widget _buildPopup(BuildContext context) {
    // 平常在輸入框上方；上面放不下（例如編輯最上面的訊息）才改到下方。
    final box = this.context.findRenderObject() as RenderBox?;
    final top = box != null && box.hasSize ? box.localToGlobal(Offset.zero).dy : double.infinity;
    final above = top > _options.length * _rowHeight + OideaSpace.space6;
    return Positioned(
      width: 300,
      child: CompositedTransformFollower(
        link: _link,
        showWhenUnlinked: false,
        targetAnchor: above ? Alignment.topLeft : Alignment.bottomLeft,
        followerAnchor: above ? Alignment.bottomLeft : Alignment.topLeft,
        offset: Offset(0, above ? -OideaSpace.space1 : OideaSpace.space1),
        child: TextFieldTapRegion(
          child: Material(
            elevation: 6,
            color: Theme.of(context).colorScheme.surface,
            borderRadius: OideaRadius.mdAll,
            clipBehavior: Clip.antiAlias,
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: OideaSpace.space1),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [for (final (i, user) in _options.indexed) _buildOption(context, i, user)],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildOption(BuildContext context, int index, ChatUser user) {
    final colors = Theme.of(context).colorScheme;
    final isEveryone = user.id == mentionAllId;
    return InkWell(
      onTap: () => _pick(user),
      onHover: (over) {
        if (over && _selected != index) setState(() => _selected = index);
      },
      canRequestFocus: false,
      child: Container(
        height: _rowHeight,
        color: index == _selected ? colors.primary.withValues(alpha: 0.12) : null,
        padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space3),
        child: Row(
          children: [
            if (isEveryone)
              const SizedBox(width: 24, child: Icon(Icons.campaign_outlined, size: OideaSize.iconMd))
            else
              ExcludeSemantics(child: UserAvatar(avatarUrl: user.avatarUrl, name: user.displayName, radius: 12)),
            const SizedBox(width: OideaSpace.space2),
            Flexible(
              child: Text(user.displayName, overflow: TextOverflow.ellipsis, style: OideaType.body),
            ),
            const SizedBox(width: OideaSpace.space2),
            Text(
              isEveryone ? '通知這裡的每個人' : '@${user.username}',
              overflow: TextOverflow.ellipsis,
              style: OideaType.caption.copyWith(color: colors.onSurface.withValues(alpha: 0.6)),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return CompositedTransformTarget(
      link: _link,
      child: OverlayPortal(
        controller: _popup,
        overlayChildBuilder: _buildPopup,
        child: TextField(
          controller: widget.controller,
          focusNode: _focus,
          autofocus: widget.autofocus,
          minLines: 1,
          maxLines: widget.maxLines,
          keyboardType: TextInputType.multiline,
          textInputAction: TextInputAction.newline,
          style: widget.style,
          decoration: widget.decoration,
        ),
      ),
    );
  }
}
