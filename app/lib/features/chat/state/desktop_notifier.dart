import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/chat_events.dart';
import '../models/chat_link.dart';
import '../models/chat_models.dart';
import '../platform/page_host.dart';
import 'channel_list.dart';
import 'chat_event_bus.dart';
import 'chat_scope.dart';
import 'conversation.dart';
import 'reading.dart';

/// 點了桌面通知之後怎麼開那個連結；由主框架接上路由。
final openLinkProvider = Provider<void Function(String link)>((ref) => (_) {});

/// 桌面通知：私訊、提到我、回覆我的討論串，以及其他會進鈴鐺的事。
/// 放在主框架上，不管人在哪一頁都會跳。
final desktopNotifierProvider = Provider<void>((ref) {
  final scope = ref.watch(chatScopeProvider);
  if (scope == null) return;
  final page = ref.watch(pageHostProvider);

  // 私訊裡提到我，會同時收到訊息與通知兩個事件，只跳一次。
  final shown = <String>{};

  /// 正在看那一串對話的話，畫面上就看得到，不用再跳。
  bool isWatching(ConversationKey key) =>
      ref.read(foregroundProvider) && ref.read(visibleConversationsProvider).containsKey(key);

  void show({required String title, required String body, required String tag, String? link}) {
    if (!shown.add(tag)) return;
    if (shown.length > 200) shown.remove(shown.first);
    page.showDesktopNotice(
      title: title,
      body: body.length > 140 ? '${body.substring(0, 140)}…' : body,
      tag: tag,
      onTap: () {
        if (link != null) ref.read(openLinkProvider)(link);
      },
    );
  }

  void onMessage(ChatMessage message) {
    if (message.sender.id == scope.userId) return;
    final channel = ref.read(channelListProvider).byId(message.channelId);
    if (channel == null || !channel.isDm) return;
    if (isWatching((channelId: message.channelId, threadId: message.parentId))) return;
    final name = message.sender.displayName;
    show(
      title: channel.dmUsers.length > 1 ? '$name（${channel.displayName}）' : name,
      body: message.plainText,
      tag: 'message:${message.id}',
      link: chatLink(message.channelId, messageId: message.id, threadId: message.parentId),
    );
  }

  void onNotification(Map<String, dynamic> json) {
    final title = json['title'];
    if (title is! String || title.isEmpty) return;
    final link = json['link'] is String ? json['link'] as String : null;
    final target = parseChatLink(link);
    if (target != null && isWatching(target.conversation)) return;
    final content = json['content'];
    show(
      title: title,
      body: content is String ? content : '',
      tag: target?.messageId == null ? 'notification:${json['id']}' : 'message:${target!.messageId}',
      link: link,
    );
  }

  final events = ref.watch(chatEventBusProvider).stream.listen((event) {
    switch (event) {
      case MessageCreated(:final message):
        onMessage(message);
      case NotificationReceived(:final notification):
        onNotification(notification);
      default:
        break;
    }
  });
  ref.onDispose(events.cancel);
});
