import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/chat_api.dart';
import '../models/chat_events.dart';
import '../models/chat_models.dart';
import 'channel_list.dart';
import 'chat_event_bus.dart';
import 'chat_scope.dart';

/// 頻道的成員名單。開著的時候，有人加入或離開會自己更新。
final channelDetailProvider = FutureProvider.autoDispose.family<ChannelDetail, String>((ref, channelId) {
  ref.watch(chatScopeProvider);
  final events = ref.watch(chatEventBusProvider).stream.listen((event) {
    final changed = switch (event) {
      SocketReady() => true,
      ChannelUpdated(:final id) => id == channelId,
      _ => false,
    };
    if (changed) ref.invalidateSelf();
  });
  ref.onDispose(events.cancel);
  return ref.watch(chatApiProvider).channel(channelId);
});

/// 在這個頻道可以提及的人（不含自己）：公開頻道是全部的人，私人頻道與私訊只有裡面的人。
final mentionCandidatesProvider = Provider.autoDispose.family<List<ChatUser>, String>((ref, channelId) {
  final me = ref.watch(chatScopeProvider)?.userId;
  final (type, dmUsers) = ref.watch(channelListProvider.select((s) {
    final channel = s.byId(channelId);
    return (channel?.type, channel?.dmUsers);
  }));
  final people = switch (type) {
    null => const <ChatUser>[],
    ChannelType.dm => dmUsers ?? const <ChatUser>[],
    ChannelType.private => [
        for (final m in ref.watch(channelDetailProvider(channelId)).valueOrNull?.members ?? const <ChannelMember>[])
          m.user,
      ],
    ChannelType.public => ref.watch(workspacePeopleProvider),
  };
  return [for (final u in people) if (u.id != me) u];
});

/// 工作空間的每一個人，照名字排。
final workspacePeopleProvider = Provider<List<ChatUser>>((ref) {
  final members = ref.watch(workspaceMembersProvider).valueOrNull ?? const <WorkspaceMember>[];
  return [for (final m in members) m.user]..sort((a, b) => a.displayName.compareTo(b.displayName));
});

/// 使用者 id → 名字，表情的「誰按的」用。
final userNamesProvider = Provider<Map<String, String>>(
  (ref) => {for (final u in ref.watch(workspacePeopleProvider)) u.id: u.displayName},
);

/// 頻道名稱 → id，訊息裡的 `#頻道` 用。
/// 未讀數一直在變，名稱很少變，所以先收成一個字串來比，免得每來一則訊息全部重畫。
final channelLinksProvider = Provider<Map<String, String>>((ref) {
  final signature = ref.watch(channelListProvider.select(
    (s) => [for (final c in s.channels) if (!c.isDm) '${c.name}\n${c.id}'].join('\n'),
  ));
  final parts = signature.split('\n');
  return {for (var i = 0; i + 1 < parts.length; i += 2) parts[i]: parts[i + 1]};
});
