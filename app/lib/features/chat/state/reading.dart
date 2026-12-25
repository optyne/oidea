import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../platform/page_host.dart';
import 'channel_list.dart';
import 'chat_scope.dart';
import 'conversation.dart';

/// 使用者正在看這個分頁（或 App 在前景）。
final foregroundProvider = StateNotifierProvider<Foreground, bool>((ref) => Foreground(ref.watch(pageHostProvider)));

class Foreground extends StateNotifier<bool> {
  Foreground(PageHost host) : super(host.isForeground) {
    _cancel = host.onForegroundChange(() => state = host.isForeground);
  }

  late final Unsubscribe _cancel;

  @override
  void dispose() {
    _cancel();
    super.dispose();
  }
}

/// 目前畫面上有哪些對話，各自是不是看得到最新的一則。由訊息列表回報。
final visibleConversationsProvider =
    StateNotifierProvider<VisibleConversations, Map<ConversationKey, bool>>((ref) => VisibleConversations());

class VisibleConversations extends StateNotifier<Map<ConversationKey, bool>> {
  VisibleConversations() : super(const {});

  void show(ConversationKey key, {required bool atLatest}) {
    if (mounted && state[key] != atLatest) state = {...state, key: atLatest};
  }

  void hide(ConversationKey key) {
    if (mounted && state.containsKey(key)) state = {...state}..remove(key);
  }
}

/// 使用者真的正在看、而且看得到最新一則的對話。新訊息進來不算未讀，也不跳通知。
final readingProvider = Provider<Set<ConversationKey>>((ref) {
  if (!ref.watch(foregroundProvider)) return const {};
  final visible = ref.watch(visibleConversationsProvider);
  return {for (final e in visible.entries) if (e.value) e.key};
});

typedef _ReadMark = ({ConversationKey key, String messageId});

/// 現在應該告訴後端「讀到哪一則」的對話。
final _dueProvider = Provider<List<_ReadMark>>((ref) {
  final me = ref.watch(chatScopeProvider)?.userId;
  final due = <_ReadMark>[];
  for (final key in ref.watch(readingProvider)) {
    final channel = ref.watch(channelListProvider.select((s) => s.byId(key.channelId)));
    if (channel == null) continue;
    final last = ref.watch(conversationProvider(key).select((s) {
      if (!s.loaded || s.hasNewer) return null;
      // 討論串只清「別人回我」的通知，自己的回覆不用標。
      return key.threadId == null ? s.messages.lastOrNull : s.messages.where((m) => m.sender.id != me).lastOrNull;
    }));
    if (last == null) continue;
    final lastReadAt = channel.lastReadAt;
    // 還沒加入的公開頻道沒有「讀到哪」，只有提到我的通知要清；不然會永遠都算沒讀過。
    final unread = !channel.isMember
        ? channel.mentionCount > 0
        : key.threadId != null ||
            channel.unreadCount > 0 ||
            lastReadAt == null ||
            lastReadAt.isBefore(last.createdAt);
    if (unread) due.add((key: key, messageId: last.id));
  }
  return due;
});

/// 標記已讀：分頁在前景、而且看得到最新一則時才做。放在主框架上，整個 App 只有一份。
final readMarkerProvider = Provider<void>((ref) {
  ref.watch(chatScopeProvider);
  final list = ref.watch(channelListProvider.notifier);
  final marked = <ConversationKey, String>{};
  final waiting = <ConversationKey, Timer>{};
  var disposed = false;

  void mark(List<_ReadMark> due) {
    if (disposed) return;
    for (final (:key, :messageId) in due) {
      if (marked[key] == messageId) continue;
      marked[key] = messageId;
      if (key.threadId == null) list.clearUnread(key.channelId);
      // 訊息連續進來時合成一次。
      waiting[key]?.cancel();
      waiting[key] = Timer(const Duration(milliseconds: 400), () async {
        final ok = await list.markRead(key, messageId);
        if (!ok && marked[key] == messageId) marked.remove(key);
      });
    }
  }

  ref.listen(_dueProvider, (_, due) => mark(due));
  // 建立 provider 的當下不能改別的 provider，所以晚一步。
  scheduleMicrotask(() {
    if (!disposed) mark(ref.read(_dueProvider));
  });

  ref.onDispose(() {
    disposed = true;
    for (final timer in waiting.values) {
      timer.cancel();
    }
  });
});
