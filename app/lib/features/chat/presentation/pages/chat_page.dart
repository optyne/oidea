import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/platform/physical_keyboard.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../auth/providers/auth_provider.dart';
import '../../../workspace/providers/workspace_provider.dart';
import '../../models/chat_events.dart';
import '../../models/chat_link.dart';
import '../../models/chat_models.dart';
import '../../platform/page_host.dart';
import '../../state/channel_list.dart';
import '../../state/chat_scope.dart';
import '../../state/composer.dart';
import '../../state/conversation.dart';
import '../../state/last_channel.dart';
import '../chat_ui.dart';
import '../widgets/channel_sidebar.dart';
import '../widgets/conversation_view.dart';
import '../widgets/message_composer.dart';
import '../widgets/pane_header.dart';

/// 聊天頁：左邊是頻道與私訊，中間是目前的對話，右邊是討論串。
///
/// 自己不包 Scaffold，提示列與手機的選單都用主框架的。
class ChatPage extends ConsumerWidget {
  const ChatPage({super.key, this.channelId, this.threadId, this.messageId});

  final String? channelId;

  /// 打開的討論串（主訊息的編號）。
  final String? threadId;

  /// 要跳過去並標示出來的訊息。
  final String? messageId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 換了工作空間，原本的頻道不在裡面。
    ref.listen(chatScopeProvider, (before, now) {
      final switched = before != null && now != null && before.workspaceId != now.workspaceId;
      if (switched && channelId != null) context.go('/chat');
    });
    final scope = ref.watch(chatScopeProvider);
    return Material(
      color: Theme.of(context).scaffoldBackgroundColor,
      child: scope == null
          ? const _NoWorkspace()
          : _Panes(
              key: ValueKey(scope),
              workspaceId: scope.workspaceId,
              channelId: channelId,
              threadId: channelId == null ? null : threadId,
              messageId: messageId,
            ),
    );
  }
}

/// 三塊永遠疊在同一個 [Stack] 裡，換頻道或縮放視窗只改位置與大小，
/// 所以左邊的列表不會重建，捲到哪裡、打到一半的字都還在。
class _Panes extends ConsumerStatefulWidget {
  const _Panes({super.key, required this.workspaceId, this.channelId, this.threadId, this.messageId});

  final String workspaceId;
  final String? channelId;
  final String? threadId;
  final String? messageId;

  @override
  ConsumerState<_Panes> createState() => _PanesState();
}

class _PanesState extends ConsumerState<_Panes> {
  /// 不到這麼寬，一次只看一塊。
  static const _twoColumns = 640.0;

  /// 不到這麼寬，討論串蓋住頻道的對話。
  static const _threeColumns = 900.0;
  static const _listWidth = 260.0;

  final _threadPane = GlobalKey();
  List<Unsubscribe> _subscriptions = const [];
  bool _oneColumn = false;
  bool _threadCovers = false;
  bool _openingDefault = false;

  /// 剛被移出或被刪掉的頻道。說明一直留著，直到打開別的頻道。
  RemovedChannel? _removed;

  /// 寬螢幕開著頻道時又點了一次「通訊」，網址回到 `/chat`：原本的頻道先留在畫面上，
  /// 等 [_openDefault] 把網址換回來，中間不會閃一下空白。
  String? _keptChannelId;

  /// 最後用過的輸入框，貼上的檔案加到這裡。
  ConversationKey? _lastUsed;

  /// 正把檔案拖在哪一串對話上面。
  ConversationKey? _dropTarget;

  ConversationKey? get _channel {
    final id = widget.channelId ?? (_oneColumn ? null : _keptChannelId);
    return id == null ? null : channelKey(id);
  }

  ConversationKey? get _thread =>
      widget.threadId == null ? null : (channelId: widget.channelId!, threadId: widget.threadId);

  @override
  void initState() {
    super.initState();
    final page = ref.read(pageHostProvider);
    _subscriptions = [page.onPasteFiles(_onPaste), page.onFileDrag(_onDrag)];
    _onOpened();
  }

  @override
  void didUpdateWidget(_Panes old) {
    super.didUpdateWidget(old);
    final same = old.channelId == widget.channelId &&
        old.threadId == widget.threadId &&
        old.messageId == widget.messageId;
    if (same) return;
    final stillIn = ref.read(channelListProvider).byId(old.channelId)?.isMember ?? false;
    _keptChannelId = widget.channelId == null && stillIn ? old.channelId : null;
    _onOpened();
  }

  @override
  void dispose() {
    for (final unsubscribe in _subscriptions) {
      unsubscribe();
    }
    super.dispose();
  }

  // ── 網址 ──

  /// 網址指到了別的頻道、討論串或訊息。
  void _onOpened() {
    if (widget.channelId == null) return;
    final channel = channelKey(widget.channelId!);
    _removed = null;
    _lastUsed = _thread ?? channel;
    unawaited(LastChannel.write(widget.workspaceId, channel.channelId));
    // 建立畫面的當下不能改狀態，晚一步。
    final messageId = widget.messageId;
    scheduleMicrotask(() {
      if (!mounted) return;
      final list = ref.read(channelListProvider);
      // 清單裡沒有：可能是剛剛才建立或把我加進去的，再抓一次才知道。
      if (list.loaded && list.byId(channel.channelId) == null) unawaited(ref.read(channelListProvider.notifier).load());
      if (messageId != null) unawaited(_jumpTo(messageId, _thread ?? channel));
    });
  }

  Future<void> _jumpTo(String messageId, ConversationKey conversation) async {
    final jump = ref.read(conversationProvider(conversation).notifier).jumpTo(messageId);
    // 編號用過就從網址拿掉：重新整理不會再跳一次，同一則通知也能再點。
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && widget.messageId == messageId) {
        _replace(chatLink(conversation.channelId, threadId: conversation.threadId));
      }
    });
    final problem = await jump;
    if (problem != null && mounted) showNotice(context, problem);
  }

  /// 換掉目前的網址，不多一筆瀏覽紀錄。
  void _replace(String location) => Router.neglect(context, () => context.go(location));

  void _closeThread() => context.go(chatLink(widget.channelId!));

  void _goBack() => widget.threadId == null ? context.go('/chat') : _closeThread();

  /// 還沒選頻道時，寬螢幕直接打開上次看的，沒有就開「全公司」，不給一整頁空白。
  Future<void> _openDefault() async {
    if (_openingDefault) return;
    _openingDefault = true;
    final last = await LastChannel.read(widget.workspaceId);
    _openingDefault = false;
    if (!mounted || widget.channelId != null || _oneColumn || _removed != null) return;
    final list = ref.read(channelListProvider);
    final lastChannel = list.byId(last);
    final target = lastChannel != null && lastChannel.isMember
        ? lastChannel
        : list.joined.firstOrNull ?? list.directMessages.firstOrNull;
    if (target != null) _replace(chatLink(target.id));
  }

  void _onRemoved(RemovedChannel? _, RemovedChannel? removed) {
    if (removed == null || removed.channel.id != _channel?.channelId) return;
    _keptChannelId = null;
    if (removed.reason == ChannelRemovedReason.left) {
      showNotice(context, removed.explanation);
    } else {
      setState(() => _removed = removed);
    }
    context.go('/chat');
  }

  // ── 貼上與拖曳檔案 ──

  /// 有對話框或看圖開在上面時，貼上與拖曳都不關聊天的事。
  bool get _covered => Navigator.of(context, rootNavigator: true).canPop();

  void _onPaste(List<PickedFile> files) {
    final target = _lastUsed == _thread ? _thread : null;
    if (!_covered) _addFiles(target ?? _visibleConversation, files);
  }

  void _onDrag(FileDrag drag) {
    final position = drag.position;
    final target = position == null || _covered ? null : _conversationAt(position);
    final files = drag.files;
    final hovered = files == null ? target : null;
    if (hovered != _dropTarget) setState(() => _dropTarget = hovered);
    if (files != null) _addFiles(target, files);
  }

  ConversationKey? get _visibleConversation => _threadCovers ? _thread ?? _channel : _channel;

  ConversationKey? _conversationAt(Offset position) {
    final pane = _threadPane.currentContext?.findRenderObject();
    final inThread = pane is RenderBox && (pane.localToGlobal(Offset.zero) & pane.size).contains(position);
    return inThread ? _thread : _visibleConversation;
  }

  void _addFiles(ConversationKey? target, List<PickedFile> files) {
    if (target == null || files.isEmpty) return;
    final channel = ref.read(channelListProvider).byId(target.channelId);
    if (channel == null) return;
    if (!channel.isMember) return showNotice(context, '加入 ${channel.title} 之後才能傳檔案');
    ref.read(composerProvider(target).notifier).addFiles(files);
  }

  // ── 畫面 ──

  @override
  Widget build(BuildContext context) {
    ref.listen<RemovedChannel?>(channelListProvider.select((s) => s.lastRemoved), _onRemoved);
    final loaded = ref.watch(channelListProvider.select((s) => s.loaded));
    return LayoutBuilder(builder: (context, box) {
      final width = box.maxWidth;
      _oneColumn = width < _twoColumns;
      _threadCovers = width < _threeColumns;
      if (loaded && widget.channelId == null && !_oneColumn && _removed == null) unawaited(_openDefault());
      // 手機的返回鍵：討論串 → 對話 → 列表。有對話框或選單開著時，先關那個。
      return BackButtonListener(
        onBackButtonPressed: () async {
          if (!_oneColumn || widget.channelId == null || _covered) return false;
          _goBack();
          return true;
        },
        child: Stack(children: _panes(context, width)),
      );
    });
  }

  List<Widget> _panes(BuildContext context, double width) {
    final channel = _channel;
    final thread = _thread;
    final surface = Theme.of(context).colorScheme.surface;
    final edge = BorderSide(color: context.hairline);
    final threadWidth = _oneColumn
        ? width
        : _threadCovers
            ? width - _listWidth
            : (width * 0.3).clamp(300.0, 420.0);
    final channelShown = channel != null && !(thread != null && _threadCovers);
    return [
      Positioned(
        key: const ValueKey('list'),
        left: 0,
        top: 0,
        bottom: 0,
        width: _oneColumn ? width : _listWidth,
        child: Visibility(
          visible: !_oneColumn || channel == null,
          maintainState: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (_removed != null && _oneColumn) _RemovedBanner(_removed!, onClose: () => setState(() => _removed = null)),
              Expanded(
                key: const ValueKey('channels'),
                child: ChannelSidebar(selectedId: channel?.channelId, isFullPage: _oneColumn),
              ),
            ],
          ),
        ),
      ),
      if (channel != null || !_oneColumn)
        Positioned(
          key: const ValueKey('channel'),
          left: _oneColumn ? 0 : _listWidth,
          right: thread != null && !_threadCovers ? threadWidth : 0,
          top: 0,
          bottom: 0,
          child: Visibility(
            visible: channelShown || channel == null,
            maintainState: true,
            child: Material(
              color: surface,
              shape: _oneColumn ? null : Border(left: edge),
              child: channel == null
                  ? _nothingOpen()
                  : _DropArea(
                      active: _dropTarget == channel,
                      conversation: channel,
                      child: _ChannelPane(
                        channelId: channel.channelId,
                        visible: channelShown,
                        onBack: _oneColumn ? _goBack : null,
                        onFocused: () => _lastUsed = channel,
                      ),
                    ),
            ),
          ),
        ),
      if (thread != null)
        Positioned(
          key: const ValueKey('thread'),
          right: 0,
          top: 0,
          bottom: 0,
          width: threadWidth,
          child: Material(
            key: _threadPane,
            color: surface,
            shape: _oneColumn ? null : Border(left: edge),
            child: _DropArea(
              active: _dropTarget == thread,
              conversation: thread,
              child: _ThreadPane(
                conversation: thread,
                coversChannel: _threadCovers,
                onClose: _closeThread,
                onFocused: () => _lastUsed = thread,
              ),
            ),
          ),
        ),
    ];
  }

  /// 寬螢幕還沒打開任何頻道時，中間那一塊。
  Widget _nothingOpen() {
    final removed = _removed;
    if (removed == null) return const SizedBox.shrink();
    return Semantics(
      liveRegion: true,
      child: EmptyStateWidget(
        icon: Icons.info_outline,
        title: removed.explanation,
        subtitle: '從左邊選別的頻道繼續聊',
      ),
    );
  }
}

/// 頻道的對話：標題列、訊息、輸入框；還沒加入的公開頻道可以先看，加入才能發言。
class _ChannelPane extends ConsumerWidget {
  const _ChannelPane({required this.channelId, required this.visible, required this.onBack, required this.onFocused});

  final String channelId;
  final bool visible;
  final VoidCallback? onBack;
  final VoidCallback onFocused;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final (channel, loaded) = ref.watch(channelListProvider.select((s) => (s.byId(channelId), s.loaded)));
    final key = channelKey(channelId);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ChannelHeader(channel: channel, onBack: onBack),
        Expanded(
          child: loaded && channel == null
              ? const EmptyStateWidget(
                  icon: Icons.lock_outline,
                  title: '看不到這個頻道',
                  subtitle: '它可能已經被刪除，或你不是成員',
                )
              : ConversationView(
                  key: ValueKey(key),
                  conversation: key,
                  visible: visible,
                  isMember: channel?.isMember ?? true,
                ),
        ),
        if (channel != null)
          channel.isMember
              ? MessageComposer(
                  key: ValueKey(key),
                  conversation: key,
                  autofocus: hasPhysicalKeyboard,
                  onFocused: onFocused,
                )
              : _JoinBar(channel: channel),
      ],
    );
  }
}

class _ThreadPane extends ConsumerWidget {
  const _ThreadPane({
    required this.conversation,
    required this.coversChannel,
    required this.onClose,
    required this.onFocused,
  });

  final ConversationKey conversation;
  final bool coversChannel;
  final VoidCallback onClose;
  final VoidCallback onFocused;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final channel = ref.watch(channelListProvider.select((s) => s.byId(conversation.channelId)));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ThreadHeader(channel: channel, coversChannel: coversChannel, onClose: onClose),
        Expanded(
          child: ConversationView(
            key: ValueKey(conversation),
            conversation: conversation,
            isMember: channel?.isMember ?? true,
          ),
        ),
        if (channel?.isMember ?? false)
          MessageComposer(
            key: ValueKey(conversation),
            conversation: conversation,
            autofocus: hasPhysicalKeyboard,
            onFocused: onFocused,
          ),
      ],
    );
  }
}

/// 還沒加入的公開頻道，輸入框的位置換成這個。
class _JoinBar extends ConsumerStatefulWidget {
  const _JoinBar({required this.channel});
  final Channel channel;

  @override
  ConsumerState<_JoinBar> createState() => _JoinBarState();
}

class _JoinBarState extends ConsumerState<_JoinBar> {
  bool _busy = false;

  Future<void> _join() async {
    setState(() => _busy = true);
    await tryAction(context, fallback: '加入失敗，請再試一次', () async {
      await ref.read(channelListProvider.notifier).join(widget.channel.id);
    });
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(OideaSpace.space3),
        decoration: BoxDecoration(border: Border(top: BorderSide(color: context.hairline))),
        child: Wrap(
          alignment: WrapAlignment.center,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: OideaSpace.space3,
          runSpacing: OideaSpace.space2,
          children: [
            Text('你還沒加入 ${widget.channel.title}，加入後就能發言', style: OideaType.body),
            FilledButton(onPressed: _busy ? null : _join, child: const Text('加入頻道')),
          ],
        ),
      );
}

/// 把檔案拖到對話上面時，說明放開會加到哪裡。
class _DropArea extends ConsumerWidget {
  const _DropArea({required this.active, required this.conversation, required this.child});

  final bool active;
  final ConversationKey conversation;
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final channel = ref.watch(channelListProvider.select((s) => s.byId(conversation.channelId)?.title));
    final target = conversation.threadId == null ? channel ?? '這裡' : '這個討論串';
    return Stack(
      fit: StackFit.expand,
      children: [
        child,
        if (active)
          IgnorePointer(
            child: Container(
              margin: const EdgeInsets.all(OideaSpace.space2),
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: Theme.of(context).colorScheme.surface.withValues(alpha: 0.9),
                borderRadius: OideaRadius.lgAll,
                border: Border.all(color: OideaTokens.accent, width: 2),
              ),
              child: Text('放開就會加到 $target', style: OideaType.bodyLg.copyWith(fontWeight: FontWeight.w600)),
            ),
          ),
      ],
    );
  }
}

/// 窄螢幕被移出頻道、回到列表時的說明。
class _RemovedBanner extends StatelessWidget {
  const _RemovedBanner(this.removed, {required this.onClose});

  final RemovedChannel removed;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) => Semantics(
        liveRegion: true,
        child: Container(
          color: pinColor.withValues(alpha: 0.16),
          padding: const EdgeInsets.only(left: OideaSpace.space4, right: OideaSpace.space2),
          child: Row(
            children: [
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: OideaSpace.space25),
                  child: Text(removed.explanation, style: OideaType.body),
                ),
              ),
              ChatIconButton(icon: Icons.close, label: '知道了', onPressed: onClose),
            ],
          ),
        ),
      );
}

/// 登入了但沒有工作空間，或工作空間還在載入。
class _NoWorkspace extends ConsumerWidget {
  const _NoWorkspace();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final workspaces = ref.watch(workspacesProvider);
    if (workspaces.isLoading || (workspaces.valueOrNull?.isNotEmpty ?? false)) return const LoadingWidget();
    return EmptyStateWidget(
      icon: Icons.apartment_outlined,
      title: '找不到你的工作空間',
      subtitle: '可能是連線不穩，重新整理再試一次。還是找不到的話，請管理員把你加進來。',
      action: FilledButton(
        onPressed: ref.read(authStateProvider.notifier).reloadWorkspaces,
        child: const Text('重新整理'),
      ),
    );
  }
}
