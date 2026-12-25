import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../mentions/mention_text_controller.dart';
import '../../data/chat_api.dart';
import '../../models/chat_models.dart';
import '../../state/channel_list.dart';
import '../../state/chat_scope.dart';
import '../../state/conversation.dart';
import '../../state/reading.dart';
import '../chat_ui.dart';
import 'chat_scroll.dart';
import 'message_tile.dart';

/// 一串對話的訊息列表：頻道與討論串共用。
///
/// 停在最底下時跟著新訊息走；往上看舊訊息時，不管上面載入了更早的、還是下面來了新的，
/// 正在看的地方都不會動。
class ConversationView extends ConsumerStatefulWidget {
  const ConversationView({super.key, required this.conversation, this.visible = true, this.isMember = true});

  final ConversationKey conversation;

  /// 被別的畫面蓋住時是 false：內容留著，但不算在看，不會標成已讀。
  final bool visible;

  /// 還沒加入的公開頻道只能看，也收不到即時事件。
  final bool isMember;

  @override
  ConsumerState<ConversationView> createState() => _ConversationViewState();
}

class _ConversationViewState extends ConsumerState<ConversationView> {
  /// 離最底下這麼近都算在底部。
  static const _bottomSlack = 24.0;

  /// 離頂端還有這麼遠就先載入更早的，捲到時已經在了。
  static const _loadAhead = 600.0;

  /// 同一個人這段時間內連續發的訊息收在一起。
  static const _groupWithin = Duration(minutes: 5);

  final _olderKey = GlobalKey();
  late final ChatScrollController _scroll = ChatScrollController(alignTop: _isThread);
  late final ConversationController _controller;
  late final VisibleConversations _visible;

  /// 正在編輯的訊息與打到一半的內容。放在這裡，捲出畫面再回來字都還在。
  final Map<String, MentionTextController> _editors = {};

  /// 列表的中心：這一則（含）以前的排在上段，之後的排在下段。null 表示最新的一則。
  ChatMessage? _center;
  bool _atBottom = true;

  /// 離底部夠遠，值得給一顆「跳到最新」。
  bool _farFromBottom = false;

  String? _highlighted;
  Timer? _highlightTimer;

  /// 「新訊息」分隔線畫在這個時間之後、別人發的第一則上面。
  DateTime? _newSince;
  bool _knowsUnread = false;

  /// 上次真的在看的時候，最後一則的時間。
  DateTime? _seenAt;

  ConversationKey get _key => widget.conversation;
  bool get _isThread => _key.threadId != null;
  ConversationState get _state => ref.read(conversationProvider(_key));

  @override
  void initState() {
    super.initState();
    _controller = ref.read(conversationProvider(_key).notifier);
    _visible = ref.read(visibleConversationsProvider.notifier);
    _noteUnread(ref.read(channelListProvider).byId(_key.channelId));
    _handleScrollRequest(_state);
    // 建立畫面的當下不能改狀態，晚一步。
    scheduleMicrotask(() {
      if (!mounted) return;
      _controller.attach(live: widget.isMember);
      _report();
    });
  }

  @override
  void didUpdateWidget(ConversationView old) {
    super.didUpdateWidget(old);
    assert(old.conversation == widget.conversation, '換一串對話要換 key，不能共用同一個畫面');
    if (old.visible != widget.visible) scheduleMicrotask(_report);
  }

  @override
  void dispose() {
    final (controller, visible, key) = (_controller, _visible, _key);
    scheduleMicrotask(() {
      visible.hide(key);
      controller.detach();
    });
    _highlightTimer?.cancel();
    for (final editor in _editors.values) {
      editor.dispose();
    }
    _scroll.dispose();
    super.dispose();
  }

  // ── 位置 ──

  /// 告訴狀態層：是不是停在底部、看不看得到最新的一則。
  void _report() {
    if (!mounted) return;
    _controller.atBottom = _atBottom;
    final state = _state;
    widget.visible
        ? _visible.show(_key, atLatest: _atBottom && state.loaded && !state.hasNewer)
        : _visible.hide(_key);
  }

  void _onMetrics(ScrollMetrics metrics) {
    final atBottom = metrics.extentBefore < _bottomSlack;
    final far = metrics.extentBefore > metrics.viewportDimension * 0.6;
    if (atBottom != _atBottom || far != _farFromBottom) {
      setState(() {
        _atBottom = atBottom;
        _farFromBottom = far;
      });
    }
    _report();
    final state = _state;
    // 失敗過就等使用者按重試，不要一直打。
    if (metrics.extentAfter < _loadAhead && state.hasOlder && !state.olderFailed) unawaited(_controller.loadOlder());
    if (metrics.extentBefore < _loadAhead && state.hasNewer) unawaited(_controller.loadNewer());
  }

  void _onChanged(ConversationState? before, ConversationState now) {
    if (before == null) return;
    if (now.scrollSeq != before.scrollSeq) {
      _handleScrollRequest(now);
    } else if (_hasLater(before, now)) {
      if (_atBottom && !before.hasNewer) {
        _center = null;
        _scroll.toBottom();
      } else {
        // 先前最後一則當中心，新的排到它下面，畫面不動。
        _center ??= before.messages.last;
      }
    }
    _trackNew(before, now);
    if (before.loaded != now.loaded || before.hasNewer != now.hasNewer) _report();
  }

  static bool _hasLater(ConversationState before, ConversationState now) =>
      before.messages.isNotEmpty &&
      now.messages.isNotEmpty &&
      compareMessages(now.messages.last, before.messages.last) > 0;

  void _handleScrollRequest(ConversationState state) {
    final request = _controller.takeScroll();
    if (request == null) return;
    final id = request.messageId;
    if (id == null) {
      _center = null;
      _atBottom = true;
      _scroll.toBottom();
      return;
    }
    _center = state.messages.where((m) => m.id == id).firstOrNull;
    // 排好之前先不算在底部，免得還沒捲過去就標成已讀。
    _atBottom = false;
    _center == null ? _scroll.toTop() : _scroll.toCenter(_centerHeight);
    _highlighted = id;
    _highlightTimer?.cancel();
    _highlightTimer = Timer(const Duration(milliseconds: 2500), () => setState(() => _highlighted = null));
  }

  /// 中心那一則的高度，也就是上一則開始的位置。排版途中不能直接問大小。
  double _centerHeight() {
    final list = _olderKey.currentContext?.findRenderObject();
    if (list is! RenderSliverMultiBoxAdaptor) return 0;
    final center = list.firstChild;
    final above = center == null ? null : list.childAfter(center);
    return (above == null ? list.geometry?.scrollExtent : list.childScrollOffset(above)) ?? 0;
  }

  // ── 新訊息分隔線 ──

  /// 打開當下的未讀從哪裡開始。之後很快就會被標成已讀，所以只記第一次看到的。
  void _noteUnread(Channel? channel) {
    if (_knowsUnread || _isThread || channel == null) return;
    _knowsUnread = true;
    if (channel.unreadCount > 0) _newSince = channel.lastReadAt ?? DateTime.utc(1970);
  }

  void _markSeen() {
    final last = _state.messages.lastOrNull;
    if (last != null) _seenAt = last.createdAt;
  }

  void _trackNew(ConversationState before, ConversationState now) {
    // 自己都開口了，前面的就是看過了。
    if (now.outbox.length > before.outbox.length) _newSince = null;
    if (ref.read(readingProvider).contains(_key)) return _markSeen();
    final seen = _seenAt;
    if (seen == null || !before.loaded || !_hasLater(before, now)) return;
    // 沒在看的時候來了新的：分隔線移到上次看到的地方。
    if (_newSince?.isBefore(seen) ?? true) _newSince = seen;
  }

  bool _isNewFromOthers(ChatMessage m, DateTime? since, String? me) =>
      since != null && m.createdAt.isAfter(since) && m.sender.id != me;

  // ── 畫面 ──

  @override
  Widget build(BuildContext context) {
    ref.listen(conversationProvider(_key), _onChanged);
    ref.listen(channelListProvider.select((s) => s.byId(_key.channelId)), (_, channel) => _noteUnread(channel));
    ref.listen(readingProvider.select((keys) => keys.contains(_key)), (_, reading) {
      if (reading) _markSeen();
    });
    final state = ref.watch(conversationProvider(_key));

    final error = state.error;
    if (error != null) {
      return AppErrorWidget(message: error, onRetry: state.unavailable ? null : _controller.retry);
    }
    if (!state.loaded) return const _Loading();
    return Stack(
      children: [
        Positioned.fill(child: _list(state)),
        if (_farFromBottom || state.hasNewer) _jumpButton(state),
      ],
    );
  }

  Widget _list(ConversationState state) {
    final me = ref.watch(chatScopeProvider.select((s) => s?.userId));
    final timeline = state.timeline;
    final center = _center;
    // 還沒確認的一律排在下段：之後別人的訊息會插在它們前面。
    final split = center == null
        ? state.messages.length
        : state.messages.where((m) => compareMessages(m, center) <= 0).length;
    final newId = _isThread ? null : timeline.where((m) => _isNewFromOthers(m, _newSince, me)).firstOrNull?.id;

    String rowKey(ChatMessage m) => m.sender.id == me ? m.clientId ?? m.id : m.id;
    final indexes = {for (final (i, m) in timeline.indexed) rowKey(m): i};

    SliverChildBuilderDelegate rows(int count, int Function(int i) position, int Function(int position) index) =>
        SliverChildBuilderDelegate(
          childCount: count,
          (context, i) {
            final at = position(i);
            final m = timeline[at];
            return KeyedSubtree(
              key: ValueKey(rowKey(m)),
              child: _row(state, m, at > 0 ? timeline[at - 1] : null, isFirstNew: m.id == newId),
            );
          },
          findChildIndexCallback: (key) {
            final at = indexes[(key as ValueKey<String>).value];
            final i = at == null ? -1 : index(at);
            return i >= 0 && i < count ? i : null;
          },
        );

    _scroll.followsBottom = !state.hasNewer;
    return NotificationListener<Notification>(
      onNotification: (n) {
        if (n is ScrollMetricsNotification && n.depth == 0) _onMetrics(n.metrics);
        if (n is ScrollUpdateNotification && n.depth == 0) _onMetrics(n.metrics);
        return false;
      },
      child: SelectionArea(
        child: CustomScrollView(
          controller: _scroll,
          reverse: true,
          center: _olderKey,
          cacheExtent: 400,
          slivers: [
            if (state.hasNewer) const SliverToBoxAdapter(child: _LoadingRow()),
            SliverList(delegate: rows(timeline.length - split, (i) => split + i, (at) => at - split)),
            SliverList(key: _olderKey, delegate: rows(split, (i) => split - 1 - i, (at) => split - 1 - at)),
            if (state.hasOlder)
              SliverToBoxAdapter(
                child: state.olderFailed
                    ? _RetryRow(onRetry: () => unawaited(_controller.loadOlder()))
                    : const _LoadingRow(),
              ),
            SliverToBoxAdapter(
              child: _isThread
                  ? _threadStart(state)
                  : state.hasOlder
                      ? null
                      : _ChannelStart(channelId: _key.channelId, isEmpty: timeline.isEmpty),
            ),
            _scroll.probe(),
          ],
        ),
      ),
    );
  }

  Widget _row(ConversationState state, ChatMessage m, ChatMessage? previous, {required bool isFirstNew}) {
    // 討論串的第一則回覆跟主訊息比日期。
    final before = previous ?? state.parent;
    final newDay = before == null || !isSameDay(before.createdAt, m.createdAt);
    final compact = previous != null &&
        !newDay &&
        !isFirstNew &&
        previous.sender.id == m.sender.id &&
        previous.type != MessageType.system &&
        m.createdAt.difference(previous.createdAt).abs() < _groupWithin;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (newDay) _DividerLine(label: formatDay(m.createdAt)),
        if (isFirstNew) const _DividerLine(label: '新訊息', color: OideaTokens.danger),
        m.type == MessageType.system ? _SystemLine(m) : _tile(m, compact: compact),
      ],
    );
  }

  Widget _tile(ChatMessage m, {bool compact = false}) => MessageTile(
        message: m,
        compact: compact,
        highlighted: m.id == _highlighted,
        inThread: _isThread,
        canAct: widget.isMember,
        editor: _editors[m.id],
        onEdit: () => setState(() => _editors[m.id] ??= MentionTextController(markup: m.content ?? '')),
        onEditDone: () {
          final editor = _editors.remove(m.id);
          setState(() {});
          // 輸入框下一次重畫才會拿掉，之後再丟。
          WidgetsBinding.instance.addPostFrameCallback((_) => editor?.dispose());
        },
      );

  Widget? _threadStart(ConversationState state) {
    final parent = state.parent;
    if (parent == null) return null;
    final replies = parent.replyCount;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: OideaSpace.space2),
        _tile(parent),
        _DividerLine(label: replies > 0 ? '$replies 則回覆' : '還沒有人回覆'),
      ],
    );
  }

  Widget _jumpButton(ConversationState state) {
    final me = ref.read(chatScopeProvider)?.userId;
    final seen = _seenAt;
    final count = state.hasNewer ? 0 : state.messages.where((m) => _isNewFromOthers(m, seen, me)).length;
    return Positioned(
      left: 0,
      right: 0,
      bottom: OideaSpace.space2,
      child: Center(
        child: FilledButton.icon(
          style: FilledButton.styleFrom(
            minimumSize: const Size(0, 34),
            padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space3),
            shape: const StadiumBorder(),
            elevation: 3,
          ),
          icon: const Icon(Icons.arrow_downward, size: OideaSize.iconSm),
          label: Text(count > 0 ? '$count 則新訊息' : '跳到最新'),
          onPressed: _controller.jumpToLatest,
        ),
      ),
    );
  }
}

/// 轉圈圈晚一點點才出現，很快就載入好的時候畫面不會閃一下。
class _Loading extends StatelessWidget {
  const _Loading();

  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: 1),
        duration: const Duration(milliseconds: 500),
        curve: const Interval(0.5, 1),
        builder: (_, opacity, child) => Opacity(opacity: opacity, child: child),
        child: Semantics(label: '載入中', child: const LoadingWidget()),
      );
}

/// 高度固定，載入前後不會把訊息推來推去。
const _edgeRowHeight = 52.0;

class _LoadingRow extends StatelessWidget {
  const _LoadingRow();

  @override
  Widget build(BuildContext context) => const SizedBox(
        height: _edgeRowHeight,
        child: Center(child: SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))),
      );
}

class _RetryRow extends StatelessWidget {
  const _RetryRow({required this.onRetry});
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => SizedBox(
        height: _edgeRowHeight,
        child: Center(
          child: TextButton.icon(
            onPressed: onRetry,
            icon: const Icon(Icons.refresh, size: OideaSize.iconSm),
            label: const Text('更早的訊息載入失敗，再試一次'),
          ),
        ),
      );
}

/// 日期、「新訊息」、「N 則回覆」的分隔線。
class _DividerLine extends StatelessWidget {
  const _DividerLine({required this.label, this.color});

  final String label;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final line = Expanded(child: Divider(height: 1, color: color?.withValues(alpha: 0.5) ?? context.hairline));
    return SelectionContainer.disabled(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space4, vertical: OideaSpace.space2),
        child: Row(
          children: [
            line,
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space3),
              child: Text(
                label,
                style: OideaType.caption.copyWith(
                  color: color ?? context.mutedText,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            line,
          ],
        ),
      ),
    );
  }
}

/// 後端發的說明，例如誰加入了頻道。
class _SystemLine extends StatelessWidget {
  const _SystemLine(this.message);
  final ChatMessage message;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space4, vertical: OideaSpace.space1),
        child: Text(
          '${message.plainText}　${formatTime(message.createdAt)}',
          textAlign: TextAlign.center,
          style: OideaType.caption.copyWith(color: context.mutedText),
        ),
      );
}

/// 頻道最前面的說明；還沒有訊息時，它就是整個畫面。
class _ChannelStart extends ConsumerWidget {
  const _ChannelStart({required this.channelId, required this.isEmpty});

  final String channelId;
  final bool isEmpty;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final channel = ref.watch(channelListProvider.select((s) {
      final c = s.byId(channelId);
      return c == null ? null : (title: c.title, isDm: c.isDm, description: c.description);
    }));
    if (channel == null) return const SizedBox(height: OideaSpace.space4);
    final description = channel.description;
    return Padding(
      padding: const EdgeInsets.fromLTRB(OideaSpace.space4, OideaSpace.space8, OideaSpace.space4, OideaSpace.space3),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(channel.isDm ? '你和 ${channel.title} 的私訊' : '${channel.title} 從這裡開始', style: OideaType.h3),
          const SizedBox(height: OideaSpace.space1),
          Text(
            channel.isDm
                ? '只有你們看得到這裡的內容。'
                : description ?? (isEmpty ? '還沒有訊息，先打聲招呼吧。' : '這是這個頻道的第一則訊息。'),
            style: OideaType.body.copyWith(color: context.mutedText),
          ),
        ],
      ),
    );
  }
}
