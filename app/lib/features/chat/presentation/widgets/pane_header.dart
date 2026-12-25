import 'package:flutter/material.dart';

import '../../../../core/theme/app_theme.dart';
import '../../models/chat_models.dart';
import '../chat_ui.dart';
import 'channel_dialogs.dart';
import 'message_lists.dart';
import 'people_widgets.dart';

/// 對話上方的標題列：頻道與討論串共用的外框。
class _PaneHeader extends StatelessWidget {
  const _PaneHeader({this.leading, required this.title, this.actions = const []});

  final Widget? leading;
  final Widget title;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) => Container(
        height: 52,
        padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space2),
        decoration: BoxDecoration(border: Border(bottom: BorderSide(color: context.hairline))),
        child: Row(children: [if (leading != null) leading!, Expanded(child: title), ...actions]),
      );
}

/// 頻道或私訊的標題列。點名稱看說明與成員。
class ChannelHeader extends StatelessWidget {
  const ChannelHeader({super.key, required this.channel, this.onBack});

  /// 頻道清單還沒載入好時是 null。
  final Channel? channel;

  /// 窄螢幕才有：回到頻道列表。
  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final c = channel;
    return _PaneHeader(
      leading: onBack == null ? null : ChatIconButton(icon: Icons.arrow_back, label: '回到列表', onPressed: onBack),
      title: c == null ? const SizedBox.shrink() : _title(context, c),
      actions: [
        if (c != null) ...[
          ChatIconButton(
            icon: Icons.push_pin_outlined,
            label: '釘選的訊息',
            onPressed: () => showPinnedMessages(context, c),
          ),
          ChatIconButton(
            icon: Icons.search,
            label: '在這裡搜尋',
            onPressed: () => showChannelSearch(context, c),
          ),
        ],
      ],
    );
  }

  Widget _title(BuildContext context, Channel c) {
    final about = c.isDm ? null : c.topic ?? c.description;
    void open() => showChannelDetails(context, c.id);
    return Align(
      alignment: Alignment.centerLeft,
      child: Semantics(
        header: true,
        button: true,
        label: '${c.title}，看成員與說明',
        onTap: open,
        excludeSemantics: true,
        child: InkWell(
          borderRadius: OideaRadius.mdAll,
          onTap: open,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space2, vertical: OideaSpace.space1),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                switch (c.type) {
                  ChannelType.dm when c.dmUsers.length == 1 => PresenceAvatar(user: c.dmUsers.first, radius: 13),
                  ChannelType.dm => const Icon(Icons.group_outlined, size: OideaSize.iconMd),
                  ChannelType.private => const Icon(Icons.lock_outline, size: 18),
                  ChannelType.public => const Icon(Icons.tag, size: OideaSize.iconMd),
                },
                const SizedBox(width: OideaSpace.space2),
                Flexible(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        c.isDm ? c.displayName : c.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: OideaType.body.copyWith(fontWeight: FontWeight.w700),
                      ),
                      if (about != null)
                        Text(
                          about.replaceAll('\n', ' '),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: OideaType.caption.copyWith(color: context.mutedText),
                        ),
                    ],
                  ),
                ),
                if (!c.isDm) ...[
                  const SizedBox(width: OideaSpace.space3),
                  Icon(Icons.group_outlined, size: OideaSize.iconSm, color: context.mutedText),
                  const SizedBox(width: OideaSpace.space05),
                  Text('${c.memberCount}', style: OideaType.caption.copyWith(color: context.mutedText)),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 討論串的標題列。
class ThreadHeader extends StatelessWidget {
  const ThreadHeader({super.key, required this.channel, required this.coversChannel, required this.onClose});

  final Channel? channel;

  /// 蓋住了頻道的對話（螢幕不夠寬），所以是「返回」而不是「關閉」。
  final bool coversChannel;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) => _PaneHeader(
        leading: coversChannel
            ? ChatIconButton(icon: Icons.arrow_back, label: '回到${channel?.title ?? '對話'}', onPressed: onClose)
            : null,
        title: Padding(
          padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space2),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Semantics(
                header: true,
                child: Text('討論串', style: OideaType.body.copyWith(fontWeight: FontWeight.w700)),
              ),
              if (channel != null)
                Text(
                  channel!.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: OideaType.caption.copyWith(color: context.mutedText),
                ),
            ],
          ),
        ),
        actions: [
          if (!coversChannel) ChatIconButton(icon: Icons.close, label: '關閉討論串', onPressed: onClose),
        ],
      );
}
