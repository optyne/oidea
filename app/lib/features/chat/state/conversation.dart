import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart' show immutable;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../../core/network/api_error.dart';
import '../data/chat_api.dart';
import '../models/chat_events.dart';
import '../models/chat_models.dart';
import 'chat_event_bus.dart';
import 'chat_scope.dart';

/// 一串對話：頻道的主訊息（[threadId] 是 null），或某一則底下的討論串。
typedef ConversationKey = ({String channelId, String? threadId});

ConversationKey channelKey(String channelId) => (channelId: channelId, threadId: null);

/// 切到別的頻道再回來時內容還在，所以不用 autoDispose。
final conversationProvider =
    StateNotifierProvider.family<ConversationController, ConversationState, ConversationKey>((ref, key) {
  ref.watch(chatScopeProvider);
  return ConversationController(
    key: key,
    api: ref.watch(chatApiProvider),
    bus: ref.watch(chatEventBusProvider),
    me: () => ref.read(chatMeProvider),
  );
});

@immutable
class ConversationState {
  const ConversationState({
    this.messages = const [],
    this.outbox = const [],
    this.parent,
    this.loaded = false,
    this.error,
    this.unavailable = false,
    this.hasOlder = false,
    this.loadingOlder = false,
    this.olderFailed = false,
    this.hasNewer = false,
    this.loadingNewer = false,
    this.scrollSeq = 0,
  });

  /// 後端確認過的訊息，舊到新，中間沒有缺口。
  final List<ChatMessage> messages;

  /// 自己剛送、還沒確認（或送失敗）的訊息。
  final List<ChatMessage> outbox;

  /// 討論串的主訊息。
  final ChatMessage? parent;

  /// 第一次載入完成了沒。
  final bool loaded;

  /// 第一次載入失敗的原因。
  final String? error;

  /// 沒有權限，或已經被刪除；重試也沒有用。
  final bool unavailable;

  final bool hasOlder;
  final bool loadingOlder;
  final bool olderFailed;

  /// 手上這一段後面還有更新的訊息（跳到舊訊息時）。這時即時訊息不接上去，免得中間缺一段。
  final bool hasNewer;
  final bool loadingNewer;

  /// 加一表示要捲動，捲去哪裡由 [ConversationController.takeScroll] 給。
  final int scrollSeq;

  /// 畫面上的順序：確認過的在前，還沒確認的排最後。
  List<ChatMessage> get timeline => hasNewer || outbox.isEmpty ? messages : [...messages, ...outbox];

  ConversationState copyWith({
    List<ChatMessage>? messages,
    List<ChatMessage>? outbox,
    ChatMessage? Function()? parent,
    bool? loaded,
    String? Function()? error,
    bool? hasOlder,
    bool? loadingOlder,
    bool? olderFailed,
    bool? hasNewer,
    bool? loadingNewer,
    int? scrollSeq,
  }) =>
      ConversationState(
        messages: messages ?? this.messages,
        outbox: outbox ?? this.outbox,
        parent: parent == null ? this.parent : parent(),
        loaded: loaded ?? this.loaded,
        error: error == null ? this.error : error(),
        unavailable: unavailable,
        hasOlder: hasOlder ?? this.hasOlder,
        loadingOlder: loadingOlder ?? this.loadingOlder,
        olderFailed: olderFailed ?? this.olderFailed,
        hasNewer: hasNewer ?? this.hasNewer,
        loadingNewer: loadingNewer ?? this.loadingNewer,
        scrollSeq: scrollSeq ?? this.scrollSeq,
      );
}

/// 要捲到哪裡；[messageId] 是 null 表示最新的訊息。
@immutable
class ScrollRequest {
  const ScrollRequest(this.messageId);
  final String? messageId;
}

/// 同編號的只留一則（以 [incoming] 為準），照時間排好。
List<ChatMessage> mergeMessages(List<ChatMessage> current, Iterable<ChatMessage> incoming) {
  final byId = {
    for (final m in current) m.id: m,
    for (final m in incoming) m.id: m,
  };
  return byId.values.toList()..sort(compareMessages);
}

/// 一段連續的訊息，前後還有沒有別的。
typedef _Window = ({List<ChatMessage> items, bool hasOlder, bool hasNewer, ChatMessage? parent});

/// 一串對話的載入、即時更新、送出與重送。
class ConversationController extends StateNotifier<ConversationState> {
  ConversationController({
    required this.key,
    required ChatApi api,
    required ChatEventBus bus,
    required ChatUser Function() me,
  })  : _api = api,
        _bus = bus,
        _me = me,
        super(const ConversationState()) {
    _events = bus.stream.listen(_onEvent);
  }

  static const pageSize = 50;

  /// 接口的上限。討論串一次拿滿；重抓最新一頁時也盡量涵蓋手上有的。
  static const maxPageSize = 100;

  final ConversationKey key;
  final ChatApi _api;
  final ChatEventBus _bus;
  final ChatUser Function() _me;
  late final StreamSubscription<ChatEvent> _events;

  int _viewers = 0;

  /// 即時事件每次接上（或可能漏接）就換一版；手上的內容是哪一版抓的。
  /// 版次落後就要重抓最新一頁。
  int _epoch = 1;
  int _loadedEpoch = 0;
  bool get _stale => _loadedEpoch < _epoch;

  /// 換掉整段內容的動作（重抓、跳轉）的編號，只有最後一個算數。
  int _windowOp = 0;
  int? _jumpOp;
  bool get _jumping => _jumpOp == _windowOp;

  int _failures = 0;
  Timer? _retryTimer;
  ScrollRequest? _scroll;
  Future<void> _sendQueue = Future.value();

  /// 進行中的抓取，各自記下期間收到的事件。
  final List<List<ChatEvent>> _recorders = [];

  /// 畫面回報：是不是停在最底下。往上看舊訊息時，重抓不可以動到畫面上的內容。
  bool atBottom = true;

  bool get _isThread => key.threadId != null;
  int get _olderPageSize => _isThread ? maxPageSize : pageSize;

  // ── 畫面開關 ──

  /// 有畫面在顯示這串對話。[live] 是 false 表示收不到即時事件（還沒加入的頻道），每次打開都重抓。
  void attach({bool live = true}) {
    if (!mounted) return;
    _viewers++;
    if (!live) _epoch++;
    if (state.error != null) state = ConversationState(outbox: state.outbox);
    if (_stale) unawaited(refresh());
  }

  void detach() {
    if (!mounted) return;
    _viewers--;
    if (_viewers > 0) return;
    _retryTimer?.cancel();
    atBottom = true;
    // 停在舊訊息那一段：下次打開要從最新的開始。
    if (state.hasNewer) _reset();
  }

  void _reset() {
    _windowOp++;
    _epoch++;
    state = ConversationState(outbox: state.outbox, scrollSeq: state.scrollSeq);
  }

  // ── 載入 ──

  /// 抓一段資料。期間收到的事件先照常套用，資料回來之後再重放一次，
  /// 舊的回應才不會蓋掉比較新的事件。
  Future<void> _fetch<T>(
    Future<T> Function() call, {
    required bool Function() wanted,
    required void Function(T data) apply,
  }) async {
    final recorded = <ChatEvent>[];
    _recorders.add(recorded);
    try {
      final data = await call();
      if (!mounted || !wanted()) return;
      apply(data);
      recorded.forEach(_apply);
    } finally {
      _recorders.remove(recorded);
    }
  }

  /// 重抓最新一頁，跟手上的合併。
  Future<void> refresh() async {
    if (!mounted || _jumping) return; // 跳轉完成後會補抓
    final op = ++_windowOp;
    final epoch = _epoch;
    _retryTimer?.cancel();
    try {
      await _fetch(
        _latest,
        // 第一次載入時，被取代的那份也先拿來顯示，比較快看得到內容。
        wanted: () => !_jumping && (op == _windowOp || !state.loaded),
        apply: (window) {
          _loadedEpoch = math.max(_loadedEpoch, epoch);
          _failures = 0;
          _applyLatest(window);
        },
      );
    } catch (e) {
      if (mounted && op == _windowOp) _refreshFailed(e);
    }
  }

  /// 失敗後由使用者按「再試一次」。
  void retry() {
    state = state.copyWith(error: () => null);
    unawaited(refresh());
  }

  Future<_Window> _latest() async {
    final threadId = key.threadId;
    if (threadId == null) {
      final limit = state.messages.length.clamp(pageSize, maxPageSize);
      final items = await _api.channelMessages(key.channelId, limit: limit);
      return (items: items, hasOlder: items.length >= limit, hasNewer: false, parent: null);
    }
    final both = await Future.wait<Object>([
      _api.message(threadId),
      _api.threadMessages(threadId, limit: maxPageSize),
    ]);
    final items = both[1] as List<ChatMessage>;
    return (items: items, hasOlder: items.length >= maxPageSize, hasNewer: false, parent: both[0] as ChatMessage);
  }

  void _show(_Window window) => _set(state.copyWith(
        loaded: true,
        error: () => null,
        messages: window.items,
        parent: () => window.parent ?? state.parent,
        hasOlder: window.hasOlder,
        olderFailed: false,
        hasNewer: window.hasNewer,
      ));

  void _applyLatest(_Window latest) {
    if (!state.loaded || (atBottom && !state.hasNewer)) return _show(latest);

    // 正在看舊訊息：畫面上的內容不動，新的接在後面。
    final parent = latest.parent ?? state.parent;
    if (state.hasNewer) return _set(state.copyWith(parent: () => parent));

    final ids = {for (final m in latest.items) m.id};
    final connected = !latest.hasOlder || state.messages.any((m) => ids.contains(m.id));
    if (!connected) {
      // 中斷期間的訊息多到接不起來，留給「跳到最新」。
      return _set(state.copyWith(parent: () => parent, hasNewer: true));
    }
    final kept = [
      if (latest.hasOlder)
        for (final m in state.messages)
          if (compareMessages(m, latest.items.first) < 0) m,
    ];
    _set(state.copyWith(
      messages: [...kept, ...latest.items],
      parent: () => parent,
      hasOlder: kept.isEmpty ? latest.hasOlder : state.hasOlder,
    ));
  }

  void _refreshFailed(Object e) {
    if (isGone(e)) {
      state = ConversationState(
        unavailable: true,
        error: _isThread ? '這則訊息已經被刪除，或你沒有權限查看' : '這個頻道已經被刪除，或你沒有權限查看',
      );
      return;
    }
    if (!state.loaded) {
      state = state.copyWith(error: () => apiErrorMessage(e, fallback: '訊息載入失敗，請稍後再試'));
    }
    // 舊內容先留著，自己再試；不然連線中斷期間的訊息會一直缺著。
    if (_viewers > 0) {
      final seconds = math.min(30, 2 << math.min(_failures++, 4));
      _retryTimer = Timer(Duration(seconds: seconds), () => unawaited(refresh()));
    }
  }

  /// 往前載入更早的訊息。
  Future<void> loadOlder() async {
    if (!state.loaded || !state.hasOlder || state.loadingOlder || state.messages.isEmpty) return;
    final oldest = state.messages.first;
    state = state.copyWith(loadingOlder: true, olderFailed: false);
    try {
      await _fetch(
        () => _olderThan(oldest),
        // 這段期間內容整個換掉的話，接上去會有缺口。
        wanted: () => state.messages.isNotEmpty && state.messages.first.id == oldest.id,
        apply: (items) => _set(state.copyWith(
          messages: mergeMessages(state.messages, items),
          hasOlder: _isFullPage(items, oldest),
        )),
      );
    } catch (_) {
      if (mounted) state = state.copyWith(olderFailed: true);
    } finally {
      if (mounted) state = state.copyWith(loadingOlder: false);
    }
  }

  Future<List<ChatMessage>> _olderThan(ChatMessage m) => _isThread
      ? _api.threadMessages(key.threadId!, before: m.id, limit: _olderPageSize)
      : _api.channelMessages(key.channelId, before: m.id, limit: _olderPageSize);

  /// 拿滿一頁、而且真的有更早的，才算前面還有；不然會一直重抓同一頁。
  bool _isFullPage(List<ChatMessage> items, ChatMessage oldest) =>
      items.length >= _olderPageSize && items.any((m) => compareMessages(m, oldest) < 0);

  /// 在舊訊息那一段往下捲：接著載入後面的，直到沒有更新的為止。
  Future<void> loadNewer() async {
    if (!state.hasNewer || state.loadingNewer || _jumping || state.messages.isEmpty) return;
    final last = state.messages.last;
    state = state.copyWith(loadingNewer: true);
    try {
      await _fetch(
        () => _api.channelMessages(key.channelId, around: last.id, limit: pageSize),
        wanted: () => state.hasNewer && state.messages.isNotEmpty && state.messages.last.id == last.id,
        apply: (items) => _set(state.copyWith(
          messages: mergeMessages(state.messages, items),
          // 一則更新的都沒有才算到底，這樣不必猜後端前後各給幾則。
          hasNewer: items.any((m) => compareMessages(m, last) > 0),
        )),
      );
    } catch (_) {
      // 還有「跳到最新」可以用，下一次捲動時也會再試。
    } finally {
      if (mounted) state = state.copyWith(loadingNewer: false);
    }
  }

  // ── 跳轉 ──

  /// 跳到某一則並標示出來。跳不過去時回傳原因（給使用者看的文字），原本的內容不動。
  Future<String?> jumpTo(String messageId) async {
    if (!mounted) return null;
    bool found(Iterable<ChatMessage> list) => messageId == key.threadId || list.any((m) => m.id == messageId);
    if (state.loaded && found(state.messages)) {
      _requestScroll(messageId);
      return null;
    }
    const notFound = '找不到這則訊息，可能已經被刪除';
    String? problem = notFound;
    final op = ++_windowOp;
    final epoch = _epoch;
    _jumpOp = op;
    try {
      await _fetch(
        () => _isThread ? _threadBackTo(messageId) : _around(messageId),
        wanted: () => op == _windowOp,
        apply: (window) {
          if (!found(window.items)) return;
          problem = null;
          _loadedEpoch = math.max(_loadedEpoch, epoch);
          _show(window);
          _requestScroll(messageId);
        },
      );
    } catch (e) {
      if (!isGone(e)) problem = apiErrorMessage(e, fallback: '訊息載入失敗，請再試一次');
    }
    // 被後來的動作取代了，不用再說什麼。
    if (!mounted || op != _windowOp) return null;
    _jumpOp = null;
    if (_stale) unawaited(refresh());
    return problem;
  }

  /// 回到最新的訊息。
  void jumpToLatest() {
    if (state.hasNewer) {
      _reset();
      unawaited(refresh());
    }
    _requestScroll(null);
  }

  Future<_Window> _around(String messageId) async {
    final items = await _api.channelMessages(key.channelId, around: messageId, limit: pageSize);
    final at = items.indexWhere((m) => m.id == messageId);
    // 前後只要還有訊息就當作還有更多，捲過去時抓一下就知道是不是到頭了。
    return (items: items, hasOlder: at > 0, hasNewer: at < items.length - 1, parent: null);
  }

  /// 討論串的接口只能往前翻，翻到有那一則為止。
  Future<_Window> _threadBackTo(String messageId) async {
    final latest = await _latest();
    var items = latest.items;
    var hasOlder = latest.hasOlder;
    for (var i = 0; i < 20 && hasOlder && !items.any((m) => m.id == messageId); i++) {
      final oldest = items.first;
      final older = await _olderThan(oldest);
      hasOlder = _isFullPage(older, oldest);
      items = mergeMessages(items, older);
    }
    return (items: items, hasOlder: hasOlder, hasNewer: false, parent: latest.parent);
  }

  void _requestScroll(String? messageId) {
    _scroll = ScrollRequest(messageId);
    state = state.copyWith(scrollSeq: state.scrollSeq + 1);
  }

  /// 畫面取走捲動的要求；每個要求只處理一次。
  ScrollRequest? takeScroll() {
    final request = _scroll;
    _scroll = null;
    return request;
  }

  // ── 送出 ──

  /// 先顯示再送。同一串對話依序送，順序跟使用者按的一樣。
  void send({
    String content = '',
    List<ChatFile> files = const [],
    MessageType type = MessageType.text,
    Map<String, dynamic>? metadata,
  }) {
    final clientId = const Uuid().v4();
    final local = ChatMessage(
      id: ChatMessage.localId(clientId),
      clientId: clientId,
      channelId: key.channelId,
      parentId: key.threadId,
      sender: _me(),
      createdAt: DateTime.now().toUtc(),
      type: type,
      content: content.isEmpty ? null : content,
      files: files,
      metadata: metadata,
      status: SendStatus.sending,
    );
    state = state.copyWith(outbox: [...state.outbox, local]);
    jumpToLatest();
    _enqueue(clientId);
  }

  /// 用同一個編號再送一次；第一次其實有送到的話，後端會回原本那則，不會變兩則。
  void resend(String clientId) {
    _patchOutbox(clientId, (m) => m.copyWith(status: SendStatus.sending, sendError: () => null));
    _enqueue(clientId);
  }

  /// 放棄送失敗的訊息。
  void discard(String clientId) {
    state = state.copyWith(outbox: [for (final m in state.outbox) if (m.clientId != clientId) m]);
  }

  void _enqueue(String clientId) => _sendQueue = _sendQueue.then((_) => _deliver(clientId));

  Future<void> _deliver(String clientId) async {
    if (!mounted) return;
    final local = state.outbox.where((m) => m.clientId == clientId && m.status == SendStatus.sending).firstOrNull;
    if (local == null) return;
    try {
      _bus.add(MessageCreated(await _api.send(
        channelId: local.channelId,
        clientId: clientId,
        parentId: local.parentId,
        content: local.content,
        fileIds: [for (final f in local.files) f.id],
        type: local.type,
        metadata: local.metadata,
      )));
    } catch (e) {
      if (!mounted) return;
      final reason = apiErrorMessage(e, fallback: '傳送失敗');
      _patchOutbox(clientId, (m) => m.copyWith(status: SendStatus.failed, sendError: () => reason));
    }
  }

  void _patchOutbox(String clientId, ChatMessage Function(ChatMessage) patch) {
    state = state.copyWith(outbox: [for (final m in state.outbox) m.clientId == clientId ? patch(m) : m]);
  }

  // ── 即時事件 ──

  void _onEvent(ChatEvent event) {
    if (!mounted) return;
    for (final recorded in _recorders) {
      recorded.add(event);
    }
    _apply(event);
    final mayHaveMissed = switch (event) {
      SocketReady() => true,
      // 剛加入：之前收不到即時事件。
      ChannelAdded(:final channel) => channel.id == key.channelId,
      _ => false,
    };
    if (!mayHaveMissed) return;
    _epoch++;
    if (_viewers > 0) unawaited(refresh());
  }

  void _apply(ChatEvent event) {
    switch (event) {
      case MessageCreated(:final message, :final parentReplyCount):
        if (message.channelId != key.channelId) return;
        if (message.parentId == key.threadId) _insert(message);
        _setReplyCount(message.parentId, parentReplyCount);
      case MessageUpdated(:final message):
        _patch(message.id, (_) => message);
      case MessageDeleted():
        _delete(event);
        _setReplyCount(event.parentId, event.parentReplyCount);
      case ReactionsChanged(:final messageId, :final reactions):
        _patch(messageId, (m) => m.copyWith(reactions: reactions));
      case PinChanged(:final messageId, :final pinned):
        _patch(messageId, (m) => m.copyWith(pinned: pinned));
      case ChannelRemoved(:final channelId):
        if (channelId != key.channelId) return;
        // 不再看得到了，內容不留在記憶體裡。
        _windowOp++;
        _epoch++;
        state = const ConversationState();
      default:
        break;
    }
  }

  void _insert(ChatMessage message) {
    // 已經有的不動：重複的「新訊息」不會比手上的新。
    if (!state.loaded || state.hasNewer || state.messages.any((m) => m.id == message.id)) return;
    _set(state.copyWith(messages: mergeMessages(state.messages, [message])));
  }

  void _setReplyCount(String? parentId, int? count) {
    if (parentId != null && count != null) _patch(parentId, (m) => m.copyWith(replyCount: count));
  }

  void _delete(MessageDeleted event) {
    if (event.tombstone || state.parent?.id == event.id) {
      return _patch(
        event.id,
        (m) => m.copyWith(
          content: () => null,
          deletedAt: m.deletedAt ?? DateTime.now().toUtc(),
          reactions: const [],
          files: const [],
          pinned: false,
        ),
      );
    }
    if (!state.messages.any((m) => m.id == event.id)) return;
    _set(state.copyWith(messages: [for (final m in state.messages) if (m.id != event.id) m]));
  }

  void _patch(String messageId, ChatMessage Function(ChatMessage) patch) {
    final inParent = state.parent?.id == messageId;
    final inList = state.messages.any((m) => m.id == messageId);
    if (!inParent && !inList) return;
    _set(state.copyWith(
      messages: inList ? [for (final m in state.messages) m.id == messageId ? patch(m) : m] : null,
      parent: inParent ? () => patch(state.parent!) : null,
    ));
  }

  /// 唯一會動到「確認過的訊息」的入口：自己的訊息一出現在裡面，就從待送的清單拿掉。
  void _set(ConversationState next) {
    if (next.outbox.isNotEmpty) {
      final myId = _me().id;
      final confirmed = {for (final m in next.messages) if (m.sender.id == myId) m.clientId};
      next = next.copyWith(outbox: [for (final m in next.outbox) if (!confirmed.contains(m.clientId)) m]);
    }
    state = next;
  }

  @override
  void dispose() {
    _events.cancel();
    _retryTimer?.cancel();
    super.dispose();
  }
}
