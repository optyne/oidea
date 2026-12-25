import 'dart:async';
import 'dart:math' as math;

import 'package:dio/dio.dart' show DioException;
import 'package:flutter/foundation.dart' show immutable;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_error.dart';
import '../../mentions/mention_markup.dart';
import '../data/chat_api.dart';
import '../models/chat_events.dart';
import '../models/chat_models.dart';
import 'chat_event_bus.dart';
import 'chat_scope.dart';
import 'conversation.dart';
import 'presence.dart';
import 'reading.dart';

/// 工作空間的成員：選人、@提及、找出自己的帳號。
final workspaceMembersProvider = FutureProvider<List<WorkspaceMember>>((ref) async {
  final scope = ref.watch(chatScopeProvider);
  if (scope == null) return const [];
  final events = ref.watch(chatEventBusProvider).stream.listen((e) {
    if (e is SocketReady) ref.invalidateSelf();
  });
  ref.onDispose(events.cancel);
  final online = ref.watch(onlineUsersProvider.notifier);
  final since = online.mark;
  final members = await ref.watch(chatApiProvider).workspaceMembers(scope.workspaceId);
  online.seed(members.map((m) => m.user), since: since);
  return members;
});

/// 自己的帳號（@帳號 的那個），成員名單還沒回來時是 null。
final _myUsernameProvider = Provider<String?>((ref) {
  final me = ref.watch(chatScopeProvider)?.userId;
  final members = ref.watch(workspaceMembersProvider).valueOrNull ?? const [];
  return members.where((m) => m.user.id == me).firstOrNull?.user.username;
});

final channelListProvider = StateNotifierProvider<ChannelListController, ChannelListState>((ref) {
  // 先把成員名單載進來，第一則「@我的帳號」就認得出來。
  ref.listen(_myUsernameProvider, (_, __) {});
  return ChannelListController(
    scope: ref.watch(chatScopeProvider),
    api: ref.watch(chatApiProvider),
    bus: ref.watch(chatEventBusProvider),
    online: ref.watch(onlineUsersProvider.notifier),
    isReading: (key) => ref.read(readingProvider).contains(key),
    myUsername: () => ref.read(_myUsernameProvider),
  );
});

/// 有多少東西等著看：側欄、分頁標題的數字。
typedef ChatBadge = ({int count, bool mentioned});

final chatBadgeProvider = Provider<ChatBadge>((ref) => ref.watch(channelListProvider.select((s) => s.badge)));

@immutable
class ChannelListState {
  const ChannelListState({this.channels = const [], this.loaded = false, this.error, this.lastRemoved});

  final List<Channel> channels;
  final bool loaded;

  /// 第一次載入失敗的原因。
  final String? error;

  /// 最近一次離開、被移出或被刪掉的頻道；正停在那個頻道的畫面要離開並說明原因。
  final RemovedChannel? lastRemoved;

  Channel? byId(String? id) => channels.where((c) => c.id == id).firstOrNull;

  /// 左欄「頻道」：加入了的，全公司排最前面，其餘照名稱。
  List<Channel> get joined => channels.where((c) => !c.isDm && c.isMember).toList()..sort(_byName);

  /// 左欄「私訊」：最近有訊息的在前。
  List<Channel> get directMessages => channels.where((c) => c.isDm).toList()
    ..sort((a, b) {
      final byTime = b.lastActivity.compareTo(a.lastActivity);
      return byTime != 0 ? byTime : a.displayName.compareTo(b.displayName);
    });

  /// 「瀏覽頻道」：所有公開頻道，不管加入了沒。
  List<Channel> get public => channels.where((c) => c.type == ChannelType.public).toList()..sort(_byName);

  static int _byName(Channel a, Channel b) {
    if (a.isDefault != b.isDefault) return a.isDefault ? -1 : 1;
    return a.name.toLowerCase().compareTo(b.name.toLowerCase());
  }

  /// 提及也算在未讀裡，討論串裡的提及則不算，所以每個頻道取大的那個。
  ChatBadge get badge => (
        count: channels.fold(0, (sum, c) => sum + math.max(c.unreadCount, c.mentionCount)),
        mentioned: channels.any((c) => c.mentionCount > 0),
      );
}

@immutable
class RemovedChannel {
  const RemovedChannel(this.channel, this.reason);

  final Channel channel;
  final ChannelRemovedReason reason;

  String get explanation => switch (reason) {
        ChannelRemovedReason.left => '你已離開${channel.title}',
        ChannelRemovedReason.removed => '你已被移出${channel.title}',
        ChannelRemovedReason.deleted => '${channel.title} 已經被刪除',
      };
}

/// 頻道與私訊的清單，以及每一個的未讀與提及數。
class ChannelListController extends StateNotifier<ChannelListState> {
  ChannelListController({
    required ChatScope? scope,
    required ChatApi api,
    required ChatEventBus bus,
    required OnlineUsers online,
    required bool Function(ConversationKey key) isReading,
    required String? Function() myUsername,
  })  : _scope = scope,
        _api = api,
        _bus = bus,
        _online = online,
        _isReading = isReading,
        _myUsername = myUsername,
        super(const ChannelListState()) {
    if (scope == null) return;
    _events = bus.stream.listen(_onEvent);
    unawaited(load());
  }

  final ChatScope? _scope;
  final ChatApi _api;
  final ChatEventBus _bus;
  final OnlineUsers _online;
  final bool Function(ConversationKey key) _isReading;
  final String? Function() _myUsername;
  StreamSubscription<ChatEvent>? _events;

  bool _loading = false;
  bool _loadAgain = false;
  List<ChatEvent>? _recorded;
  int _failures = 0;
  Timer? _retryTimer;

  /// 重抓過還是不在清單裡的頻道（例如別的工作空間的），它的訊息不用每一則都再抓一次。
  final Set<String> _notListed = {};

  /// 後端說我不是這個工作空間的成員了。換了工作空間（整個重來）之前都不用再試。
  bool _forbidden = false;

  /// 重抓整份清單。已經在抓的話，抓完再來一次。
  Future<void> load() async {
    final scope = _scope;
    if (scope == null || !mounted || _forbidden) return;
    _loadAgain = true;
    if (_loading) return;
    _loading = true;
    _retryTimer?.cancel();
    try {
      while (_loadAgain && mounted) {
        _loadAgain = false;
        final since = _online.mark;
        final recorded = _recorded = [];
        final channels = await _api.channels(scope.workspaceId);
        _recorded = null;
        if (!mounted) return;
        state = ChannelListState(channels: channels, loaded: true, lastRemoved: state.lastRemoved);
        _online.seed([for (final c in channels) ...c.dmUsers], since: since);
        for (final event in recorded) {
          // 看不出回應裡算進這則新訊息了沒，再抓一次才準。
          event is MessageCreated ? _loadAgain = true : _apply(event);
        }
      }
      _failures = 0;
    } catch (e) {
      if (!mounted) return;
      if (_isForbidden(e)) {
        // 已經不是這個工作空間的成員了：清單不能留著，也不用再試。
        _forbidden = true;
        state = ChannelListState(error: '你已經不在這個工作空間了', lastRemoved: state.lastRemoved);
        return;
      }
      if (!state.loaded) {
        state = ChannelListState(error: apiErrorMessage(e, fallback: '頻道載入失敗，請稍後再試'));
      }
      final seconds = math.min(30, 2 << math.min(_failures++, 4));
      _retryTimer = Timer(Duration(seconds: seconds), () => unawaited(load()));
    } finally {
      _loading = false;
      _recorded = null;
    }
  }

  static bool _isForbidden(Object error) => error is DioException && error.response?.statusCode == 403;

  void retry() {
    if (_forbidden) return;
    state = const ChannelListState();
    unawaited(load());
  }

  // ── 使用者的操作 ──
  // 結果跟後端推來的事件走同一條路，所以其他畫面也會一起更新。

  Future<Channel> _added(Future<Channel> request) async {
    final channel = await request;
    _bus.add(ChannelAdded(channel));
    return channel;
  }

  Future<Channel> create({
    required String name,
    required bool isPrivate,
    String? description,
    List<String> memberIds = const [],
  }) =>
      _added(_api.createChannel(
        workspaceId: _scope!.workspaceId,
        name: name,
        isPrivate: isPrivate,
        description: description,
        memberIds: memberIds,
      ));

  Future<Channel> openDm(List<String> userIds) => _added(_api.openDm(_scope!.workspaceId, userIds));

  Future<Channel> join(String id) => _added(_api.joinChannel(id));

  Future<void> leave(String id) async {
    await _api.leaveChannel(id);
    _bus.add(ChannelRemoved(id, ChannelRemovedReason.left));
  }

  Future<void> delete(String id) async {
    await _api.deleteChannel(id);
    _bus.add(ChannelRemoved(id, ChannelRemovedReason.deleted));
  }

  Future<void> update(String id, {String? name, String? description, String? topic}) async {
    final channel = await _api.updateChannel(id, name: name, description: description, topic: topic);
    if (mounted) _put(channel);
  }

  /// 先把畫面上的未讀清掉；後端的結果隨後由 [markRead] 帶回來。
  void clearUnread(String channelId) {
    if (mounted) _update(channelId, (c) => c.unreadCount == 0 ? c : c.copyWith(unreadCount: 0));
  }

  Future<bool> markRead(ConversationKey key, String messageId) async {
    try {
      _bus.add(await _api.markRead(
        key.channelId,
        lastMessageId: key.threadId == null ? messageId : null,
        threadId: key.threadId,
      ));
      return true;
    } catch (_) {
      return false; // 下次看到新訊息或重新連上時會再標
    }
  }

  // ── 即時事件 ──

  void _onEvent(ChatEvent event) {
    if (!mounted) return;
    _recorded?.add(event);
    _apply(event);
  }

  void _apply(ChatEvent event) {
    switch (event) {
      case SocketReady():
        _notListed.clear();
        unawaited(load());
      case MessageCreated(:final message):
        _onMessage(message);
      case MessageDeleted(:final channelId):
        // 刪掉的可能是還沒讀的那一則，數字由後端重算。
        if (state.byId(channelId)?.hasUnread ?? false) unawaited(load());
      case ChannelAdded(:final channel):
        // 連線同時收得到別的工作空間的事件，那些頻道不屬於這份清單。
        final elsewhere = channel.workspaceId.isNotEmpty && channel.workspaceId != _scope!.workspaceId;
        elsewhere ? _notListed.add(channel.id) : _put(channel);
      case ChannelUpdated(:final id):
        _update(id, event.applyTo);
      case ChannelRead():
        _update(event.channelId, (c) {
          final at = event.lastReadAt;
          final forward = at != null && (c.lastReadAt == null || at.isAfter(c.lastReadAt!));
          return c.copyWith(
            lastReadAt: forward ? at : null,
            unreadCount: event.unreadCount,
            mentionCount: event.mentionCount,
          );
        });
      case ChannelRemoved():
        _remove(event);
      default:
        break;
    }
  }

  void _onMessage(ChatMessage message) {
    if (state.byId(message.channelId) == null) {
      // 沒見過的頻道，例如別人剛開的私訊。抓過一次還是沒有的就不再抓。
      if (state.loaded && _notListed.add(message.channelId)) unawaited(load());
      return;
    }
    final me = _scope!.userId;
    final counts =
        message.sender.id != me && !_isReading((channelId: message.channelId, threadId: message.parentId));
    _update(message.channelId, (c) {
      final counted = counts && c.isMember;
      final mentioned = counted && mentionsMe(message.content, userId: me, username: _myUsername());
      final newer = !message.isReply && (c.lastMessageAt == null || message.createdAt.isAfter(c.lastMessageAt!));
      return c.copyWith(
        lastMessageAt: newer ? message.createdAt : null,
        unreadCount: counted && !message.isReply ? c.unreadCount + 1 : null,
        mentionCount: mentioned ? c.mentionCount + 1 : null,
      );
    });
  }

  void _remove(ChannelRemoved event) {
    final channel = state.byId(event.channelId);
    final deleted = event.reason == ChannelRemovedReason.deleted;
    if (channel == null || (!channel.isMember && !deleted)) return;
    // 公開頻道離開後還是看得到、可以再加入。
    final stays = channel.type == ChannelType.public && !deleted;
    state = ChannelListState(
      loaded: state.loaded,
      lastRemoved: RemovedChannel(channel, event.reason),
      channels: [
        for (final c in state.channels)
          if (c.id != event.channelId)
            c
          else if (stays)
            c.copyWith(isMember: false, canManage: false, unreadCount: 0, mentionCount: 0),
      ],
    );
    // 被移出整個工作空間時，後端也是一個頻道一個頻道送「被移出」，從事件分不出來；
    // 重抓一次，真的不在工作空間了會拿到 403，清單就清掉。
    if (stays && event.reason == ChannelRemovedReason.removed) unawaited(load());
  }

  void _put(Channel channel) {
    if (state.byId(channel.id) != null) return _update(channel.id, (_) => channel);
    if (state.loaded) _setChannels([...state.channels, channel]);
  }

  void _update(String id, Channel Function(Channel c) change) =>
      _setChannels([for (final c in state.channels) c.id == id ? change(c) : c]);

  void _setChannels(List<Channel> channels) => state = ChannelListState(
        channels: channels,
        loaded: state.loaded,
        error: state.error,
        lastRemoved: state.lastRemoved,
      );

  @override
  void dispose() {
    _events?.cancel();
    _retryTimer?.cancel();
    super.dispose();
  }
}
