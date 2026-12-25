import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../models/chat_link.dart';
import '../../models/chat_models.dart';
import '../../state/channel_list.dart';
import '../../state/chat_scope.dart';
import '../../state/people.dart';
import '../../state/presence.dart';
import '../chat_ui.dart';

/// 頭像右下角加上線的綠點。
class PresenceAvatar extends ConsumerWidget {
  const PresenceAvatar({super.key, required this.user, this.radius = 14, this.background});

  final ChatUser user;
  final double radius;

  /// 綠點外圈的顏色，要跟底色一樣。
  final Color? background;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final online = ref.watch(onlineUsersProvider.select((ids) => ids.contains(user.id)));
    return Stack(
      clipBehavior: Clip.none,
      children: [
        ExcludeSemantics(child: UserAvatar(avatarUrl: user.avatarUrl, name: user.displayName, radius: radius)),
        if (online)
          Positioned(
            right: -1,
            bottom: -1,
            child: Semantics(
              label: '在線上',
              child: Container(
                width: 10,
                height: 10,
                decoration: BoxDecoration(
                  color: const Color(0xFF22C55E),
                  shape: BoxShape.circle,
                  border: Border.all(color: background ?? Theme.of(context).colorScheme.surface, width: 1.5),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

/// 選人：搜尋、勾選，選到的人排成一列可以取消。
class PeoplePicker extends StatefulWidget {
  const PeoplePicker({
    super.key,
    required this.people,
    required this.selected,
    required this.onChanged,
    this.max = 50,
    this.autofocus = false,
  });

  final List<ChatUser> people;
  final Set<String> selected;
  final ValueChanged<Set<String>> onChanged;
  final int max;
  final bool autofocus;

  @override
  State<PeoplePicker> createState() => _PeoplePickerState();
}

class _PeoplePickerState extends State<PeoplePicker> {
  final _search = TextEditingController();

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  List<ChatUser> get _matches {
    final text = _search.text.trim().toLowerCase();
    return [
      for (final u in widget.people)
        if (u.displayName.toLowerCase().contains(text) || u.username.toLowerCase().contains(text)) u,
    ];
  }

  void _toggle(ChatUser user) {
    final next = {...widget.selected};
    if (!next.remove(user.id)) {
      if (next.length >= widget.max) return showNotice(context, '最多選 ${widget.max} 個人');
      next.add(user.id);
      _search.clear();
    }
    setState(() {});
    widget.onChanged(next);
  }

  @override
  Widget build(BuildContext context) {
    final matches = _matches;
    final chosen = [for (final u in widget.people) if (widget.selected.contains(u.id)) u];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space5),
          child: TextField(
            controller: _search,
            autofocus: widget.autofocus,
            onChanged: (_) => setState(() {}),
            // 按 Enter 選第一個符合的人，可以一路打字選下去。
            onSubmitted: (_) {
              if (_search.text.trim().isNotEmpty && matches.isNotEmpty) _toggle(matches.first);
            },
            textInputAction: TextInputAction.search,
            onEditingComplete: () {},
            decoration: const InputDecoration(
              hintText: '輸入名字找人',
              prefixIcon: Icon(Icons.search),
              isDense: true,
            ),
          ),
        ),
        if (chosen.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(OideaSpace.space5, OideaSpace.space2, OideaSpace.space5, 0),
            child: Wrap(
              spacing: OideaSpace.space15,
              runSpacing: OideaSpace.space1,
              children: [
                for (final u in chosen)
                  InputChip(
                    label: Text(u.displayName),
                    onDeleted: () => _toggle(u),
                    deleteButtonTooltipMessage: '取消選取 ${u.displayName}',
                  ),
              ],
            ),
          ),
        const SizedBox(height: OideaSpace.space2),
        Expanded(
          child: matches.isEmpty
              ? Center(
                  child: Text(
                    widget.people.isEmpty ? '沒有其他人可以選' : '找不到「${_search.text.trim()}」',
                    style: OideaType.body.copyWith(color: context.mutedText),
                  ),
                )
              : ListView.builder(
                  itemCount: matches.length,
                  itemBuilder: (context, i) {
                    final user = matches[i];
                    return CheckboxListTile(
                      value: widget.selected.contains(user.id),
                      onChanged: (_) => _toggle(user),
                      dense: true,
                      contentPadding: const EdgeInsets.symmetric(horizontal: OideaSpace.space5),
                      secondary: PresenceAvatar(user: user),
                      title: Text(user.displayName, style: OideaType.body),
                      subtitle: user.username.isEmpty ? null : Text('@${user.username}', style: OideaType.caption),
                    );
                  },
                ),
        ),
      ],
    );
  }
}

/// 點頭像、名字或提及時看到的小卡片。[userId] 可以是使用者 id，或舊式的 `@帳號`。
Future<void> showUserCard(BuildContext context, WidgetRef ref, String userId) async {
  final people = ref.read(workspacePeopleProvider);
  final user = people.where((u) => u.id == userId || '@${u.username}' == userId).firstOrNull;
  if (user == null) return;
  final isMe = user.id == ref.read(chatScopeProvider)?.userId;
  final wantsDm = await showDialog<bool>(
    context: context,
    builder: (context) => ChatDialog(
      title: user.displayName,
      actions: [
        if (!isMe)
          FilledButton.icon(
            icon: const Icon(Icons.chat_bubble_outline, size: OideaSize.iconSm),
            label: const Text('傳私訊'),
            onPressed: () => Navigator.pop(context, true),
          ),
      ],
      child: Padding(
        padding: const EdgeInsets.fromLTRB(
            OideaSpace.space5, OideaSpace.space1, OideaSpace.space5, OideaSpace.space4),
        child: Row(
          children: [
            PresenceAvatar(user: user, radius: 28),
            const SizedBox(width: OideaSpace.space4),
            Expanded(
              child: Consumer(builder: (context, ref, _) {
                final online = ref.watch(onlineUsersProvider).contains(user.id);
                return Text(
                  '@${user.username}\n${isMe ? '這是你自己' : (online ? '在線上' : '離線')}',
                  style: OideaType.body.copyWith(color: context.mutedText),
                );
              }),
            ),
          ],
        ),
      ),
    ),
  );
  if (wantsDm == true && context.mounted) await openDmWith(context, ref, [user.id]);
}

/// 打開跟這些人的私訊；原本就有的會直接接著聊。
Future<bool> openDmWith(BuildContext context, WidgetRef ref, List<String> userIds) =>
    tryAction(context, fallback: '私訊打不開，請稍後再試', () async {
      final channel = await ref.read(channelListProvider.notifier).openDm(userIds);
      if (context.mounted) context.go(chatLink(channel.id));
    });
