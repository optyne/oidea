import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../../shared/widgets/count_badge.dart';
import '../../../../shared/widgets/notification_badge.dart';
import '../../../search/presentation/widgets/command_palette.dart';
import '../../models/chat_link.dart';
import '../../models/chat_models.dart';
import '../../platform/page_host.dart';
import '../../state/channel_list.dart';
import '../../state/connection.dart';
import '../../state/desktop_notice_prompt.dart';
import '../chat_ui.dart';
import 'channel_dialogs.dart';
import 'people_widgets.dart';

/// 左欄：頻道與私訊兩區，未讀粗體加數字，提到我的是紅色數字。
class ChannelSidebar extends ConsumerWidget {
  const ChannelSidebar({super.key, this.selectedId, this.isFullPage = false});

  final String? selectedId;

  /// 手機寬度時自己就是一頁，標題列要有選單、搜尋與通知。
  final bool isFullPage;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final offline = ref.watch(chatOfflineProvider);
    final notice = ref.watch(desktopNoticePromptProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _Header(isFullPage: isFullPage, notice: notice),
        if (offline) const _OfflineBanner(),
        if (notice.showCard) const _DesktopNoticeCard(),
        Expanded(child: _List(selectedId: selectedId)),
      ],
    );
  }
}

class _Header extends ConsumerWidget {
  const _Header({required this.isFullPage, required this.notice});

  final bool isFullPage;
  final DesktopNoticePromptState notice;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final shell = Scaffold.maybeOf(context);
    return SizedBox(
      height: 52,
      child: Padding(
        padding: const EdgeInsets.only(left: OideaSpace.space4, right: OideaSpace.space2),
        child: Row(
          children: [
            if (isFullPage && (shell?.hasDrawer ?? false))
              ChatIconButton(icon: Icons.menu, label: '開啟選單', onPressed: shell!.openDrawer),
            Expanded(
              child: Semantics(
                header: true,
                child: Text('通訊', style: OideaType.bodyLg.copyWith(fontWeight: FontWeight.w700)),
              ),
            ),
            if (notice.canTurnOn && !notice.showCard)
              ChatIconButton(
                icon: Icons.notifications_off_outlined,
                label: '開啟桌面通知',
                onPressed: () => _turnOnNotices(context, ref),
              ),
            if (isFullPage) ...[
              ChatIconButton(icon: Icons.search, label: '搜尋', onPressed: () => showCommandPalette(context)),
              const NotificationBadge(),
            ],
          ],
        ),
      ),
    );
  }
}

Future<void> _turnOnNotices(BuildContext context, WidgetRef ref) async {
  final result = await ref.read(desktopNoticePromptProvider.notifier).turnOn();
  if (!context.mounted) return;
  switch (result) {
    case DesktopNotice.allowed:
      showNotice(context, '桌面通知開好了，有人找你時會跳出來');
    case DesktopNotice.blocked:
      showNotice(context, '瀏覽器擋住了通知。請按網址列左邊的圖示，把「通知」改成允許');
    case DesktopNotice.notAsked || DesktopNotice.unsupported:
      break;
  }
}

class _OfflineBanner extends StatelessWidget {
  const _OfflineBanner();

  @override
  Widget build(BuildContext context) => Semantics(
        liveRegion: true,
        child: Container(
          color: pinColor.withValues(alpha: 0.16),
          padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space4, vertical: OideaSpace.space15),
          child: const Text('連線中斷，重新連線中…', style: OideaType.bodySm),
        ),
      );
}

class _DesktopNoticeCard extends ConsumerWidget {
  const _DesktopNoticeCard();

  @override
  Widget build(BuildContext context, WidgetRef ref) => Container(
        margin: const EdgeInsets.fromLTRB(OideaSpace.space3, 0, OideaSpace.space3, OideaSpace.space2),
        padding: const EdgeInsets.fromLTRB(OideaSpace.space3, OideaSpace.space2, OideaSpace.space1, OideaSpace.space1),
        decoration: BoxDecoration(
          color: OideaTokens.accent.withValues(alpha: 0.08),
          borderRadius: OideaRadius.mdAll,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('有人私訊或提到你時，要不要跳出桌面通知？', style: OideaType.bodySm),
            Wrap(
              children: [
                TextButton(onPressed: () => _turnOnNotices(context, ref), child: const Text('開啟桌面通知')),
                TextButton(
                  style: TextButton.styleFrom(foregroundColor: context.mutedText),
                  onPressed: () => ref.read(desktopNoticePromptProvider.notifier).dismiss(),
                  child: const Text('不用了'),
                ),
              ],
            ),
          ],
        ),
      );
}

class _List extends ConsumerWidget {
  const _List({required this.selectedId});
  final String? selectedId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(channelListProvider);
    if (state.error != null) {
      return AppErrorWidget(message: state.error!, onRetry: ref.read(channelListProvider.notifier).retry);
    }
    if (!state.loaded) return const LoadingWidget();
    final dms = state.directMessages;
    return ListView(
      padding: const EdgeInsets.only(bottom: OideaSpace.space4),
      children: [
        _SectionHeader('頻道', action: '建立頻道', onAction: () => showCreateChannelDialog(context)),
        for (final c in state.joined) _ChannelRow(c, key: ValueKey(c.id), selected: c.id == selectedId),
        // 正在看、但還沒加入的公開頻道也列出來，看得出自己在哪。
        for (final c in state.public)
          if (!c.isMember && c.id == selectedId) _ChannelRow(c, key: ValueKey(c.id), selected: true),
        _Row(
          leading: Icon(Icons.travel_explore_outlined, size: 17, color: context.mutedText),
          label: '瀏覽頻道',
          muted: true,
          onTap: () => showBrowseChannelsDialog(context),
        ),
        const SizedBox(height: OideaSpace.space3),
        _SectionHeader('私訊', action: '開私訊', onAction: () => showNewDmDialog(context)),
        for (final c in dms) _ChannelRow(c, key: ValueKey(c.id), selected: c.id == selectedId),
        if (dms.isEmpty)
          _Row(
            leading: Icon(Icons.person_add_alt, size: 17, color: context.mutedText),
            label: '找同事聊聊',
            muted: true,
            onTap: () => showNewDmDialog(context),
          ),
      ],
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader(this.title, {required this.action, required this.onAction});

  final String title;
  final String action;
  final VoidCallback onAction;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(OideaSpace.space4, OideaSpace.space1, OideaSpace.space2, OideaSpace.space05),
        child: Row(
          children: [
            Expanded(
              child: Semantics(
                header: true,
                child: Text(
                  title,
                  style: OideaType.caption.copyWith(color: context.mutedText, fontWeight: FontWeight.w600),
                ),
              ),
            ),
            ChatIconButton(icon: Icons.add, label: action, size: 28, onPressed: onAction),
          ],
        ),
      );
}

class _ChannelRow extends StatelessWidget {
  const _ChannelRow(this.channel, {super.key, required this.selected});

  final Channel channel;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final c = channel;
    final color = selected ? OideaTokens.accent : context.mutedText;
    return _Row(
      leading: switch (c.type) {
        ChannelType.dm when c.dmUsers.length == 1 => PresenceAvatar(user: c.dmUsers.first, radius: 10),
        ChannelType.dm => Icon(Icons.group_outlined, size: 18, color: color),
        ChannelType.private => Icon(Icons.lock_outline, size: 16, color: color),
        ChannelType.public => Icon(Icons.tag, size: 17, color: color),
      },
      label: c.isDm ? c.displayName : c.name,
      semanticLabel: [
        c.title,
        if (c.unreadCount > 0) '${c.unreadCount} 則未讀',
        if (c.mentionCount > 0) '提到你 ${c.mentionCount} 次',
      ].join('，'),
      selected: selected,
      unread: c.hasUnread,
      count: c.unreadCount > c.mentionCount ? c.unreadCount : c.mentionCount,
      mentioned: c.mentionCount > 0,
      onTap: () => context.go(chatLink(c.id)),
    );
  }
}

/// 左欄的一列。
class _Row extends StatelessWidget {
  const _Row({
    required this.leading,
    required this.label,
    required this.onTap,
    this.semanticLabel,
    this.selected = false,
    this.unread = false,
    this.muted = false,
    this.count = 0,
    this.mentioned = false,
  });

  final Widget leading;
  final String label;
  final String? semanticLabel;
  final VoidCallback onTap;
  final bool selected;
  final bool unread;
  final bool muted;
  final int count;
  final bool mentioned;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space2, vertical: 1),
        child: Semantics(
          button: true,
          selected: selected,
          label: semanticLabel ?? label,
          onTap: onTap,
          excludeSemantics: true,
          child: Material(
            color: selected ? OideaTokens.accent.withValues(alpha: context.isDark ? 0.28 : 0.12) : Colors.transparent,
            borderRadius: OideaRadius.mdAll,
            child: InkWell(
              borderRadius: OideaRadius.mdAll,
              onTap: onTap,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 34),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space2),
                  child: Row(
                    children: [
                      SizedBox(width: 22, child: Center(child: leading)),
                      const SizedBox(width: OideaSpace.space2),
                      Expanded(
                        child: Text(
                          label,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: OideaType.body.copyWith(
                            color: muted && !unread ? context.mutedText : null,
                            fontWeight: unread ? FontWeight.w700 : (selected ? FontWeight.w600 : FontWeight.w400),
                          ),
                        ),
                      ),
                      if (count > 0) CountBadge(count, urgent: mentioned),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
}
