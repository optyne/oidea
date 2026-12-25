import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/network/api_error.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../data/chat_api.dart';
import '../../models/chat_link.dart';
import '../../models/chat_models.dart';
import '../../state/channel_list.dart';
import '../../state/chat_scope.dart';
import '../../state/people.dart';
import '../chat_ui.dart';
import 'people_widgets.dart';

/// 建立頻道，接著可以馬上拉人進來。
Future<void> showCreateChannelDialog(BuildContext context) async {
  final channel = await showDialog<Channel>(context: context, builder: (_) => const _EditChannelDialog());
  if (channel == null || !context.mounted) return;
  context.go(chatLink(channel.id));
  await showAddMembersDialog(context, channel, isNew: true);
}

/// 所有公開頻道：先看看、加入。
Future<void> showBrowseChannelsDialog(BuildContext context) async {
  final id = await showDialog<String>(context: context, builder: (_) => const _BrowseDialog());
  if (id != null && context.mounted) context.go(chatLink(id));
}

/// 選人開私訊。
Future<void> showNewDmDialog(BuildContext context) =>
    showDialog<void>(context: context, builder: (_) => const _NewDmDialog());

/// 把同事加進頻道。
Future<void> showAddMembersDialog(BuildContext context, Channel channel, {bool isNew = false}) async {
  final count = await showDialog<int>(
    context: context,
    builder: (_) => _AddMembersDialog(channel: channel, isNew: isNew),
  );
  if (count != null && context.mounted) showNotice(context, '已把 $count 個人加入 ${channel.title}');
}

/// 頻道的說明與成員，以及改名、拉人、離開、刪除。
Future<void> showChannelDetails(BuildContext context, String channelId) =>
    showDialog<void>(context: context, builder: (_) => _DetailsDialog(channelId: channelId));

const _formPadding = EdgeInsets.symmetric(horizontal: OideaSpace.space5, vertical: OideaSpace.space1);

/// 建立頻道，或改既有頻道的名稱、主題、說明。
class _EditChannelDialog extends ConsumerStatefulWidget {
  const _EditChannelDialog({this.channel});

  /// null 表示建立新的。
  final Channel? channel;

  @override
  ConsumerState<_EditChannelDialog> createState() => _EditChannelDialogState();
}

class _EditChannelDialogState extends ConsumerState<_EditChannelDialog> {
  late final _name = TextEditingController(text: widget.channel?.name);
  late final _topic = TextEditingController(text: widget.channel?.topic);
  late final _description = TextEditingController(text: widget.channel?.description);
  bool _isPrivate = false;
  bool _busy = false;
  String? _error;

  /// 大家習慣連 `#` 一起打。
  String get _cleanName => _name.text.trim().replaceFirst(RegExp(r'^[#＃]+\s*'), '');

  @override
  void dispose() {
    _name.dispose();
    _topic.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_busy || _cleanName.isEmpty) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final list = ref.read(channelListProvider.notifier);
    final channel = widget.channel;
    final topic = _topic.text.trim();
    final description = _description.text.trim();
    try {
      Channel? created;
      if (channel == null) {
        created = await list.create(name: _cleanName, isPrivate: _isPrivate, description: description);
      } else {
        // 只送有改的，才不會蓋掉別人同時改的其他欄位。
        await list.update(
          channel.id,
          name: _cleanName == channel.name ? null : _cleanName,
          topic: topic == (channel.topic ?? '') ? null : topic,
          description: description == (channel.description ?? '') ? null : description,
        );
      }
      if (mounted) Navigator.pop(context, created);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = apiErrorMessage(e, fallback: channel == null ? '頻道建立失敗，請再試一次' : '儲存失敗，請再試一次');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final isNew = widget.channel == null;
    return ChatDialog(
      title: isNew ? '建立頻道' : '編輯頻道',
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
        ListenableBuilder(
          listenable: _name,
          builder: (_, __) => FilledButton(
            onPressed: _busy || _cleanName.isEmpty ? null : _save,
            child: Text(isNew ? '建立' : '儲存'),
          ),
        ),
      ],
      child: SingleChildScrollView(
        padding: _formPadding,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextField(
              controller: _name,
              autofocus: true,
              maxLength: 50,
              decoration: const InputDecoration(labelText: '名稱', hintText: '例如：行銷、官網改版', prefixText: '# '),
              onSubmitted: (_) => _save(),
            ),
            if (!isNew) ...[
              const SizedBox(height: OideaSpace.space2),
              TextField(
                controller: _topic,
                maxLength: 200,
                decoration: const InputDecoration(labelText: '主題', hintText: '顯示在頻道上方的一句話'),
              ),
            ],
            const SizedBox(height: OideaSpace.space2),
            TextField(
              controller: _description,
              minLines: 1,
              maxLines: 4,
              maxLength: 500,
              decoration: InputDecoration(labelText: isNew ? '說明（可以不填）' : '說明', hintText: '這個頻道用來做什麼'),
            ),
            if (isNew)
              SwitchListTile(
                value: _isPrivate,
                onChanged: _busy ? null : (on) => setState(() => _isPrivate = on),
                contentPadding: EdgeInsets.zero,
                title: const Text('私人頻道', style: OideaType.body),
                subtitle: Text(
                  _isPrivate ? '只有被加入的人看得到。' : '公司裡的每個人都找得到、可以加入。',
                  style: OideaType.caption.copyWith(color: context.mutedText),
                ),
              ),
            if (_error != null) ...[const SizedBox(height: OideaSpace.space2), InlineError(_error!)],
          ],
        ),
      ),
    );
  }
}

class _BrowseDialog extends ConsumerStatefulWidget {
  const _BrowseDialog();

  @override
  ConsumerState<_BrowseDialog> createState() => _BrowseDialogState();
}

class _BrowseDialogState extends ConsumerState<_BrowseDialog> {
  String _search = '';

  /// 正在加入的頻道。
  final Set<String> _joining = {};

  /// 正在重抓清單。
  bool _refreshing = true;

  @override
  void initState() {
    super.initState();
    // 別人新建、改名、刪掉的公開頻道，沒加入的人收不到事件，所以打開時重抓一次。
    unawaited(_refresh());
  }

  Future<void> _refresh() async {
    await ref.read(channelListProvider.notifier).load();
    if (mounted) setState(() => _refreshing = false);
  }

  Future<void> _join(Channel channel) async {
    setState(() => _joining.add(channel.id));
    final joined = await tryAction(context, fallback: '加入失敗，請再試一次', () async {
      await ref.read(channelListProvider.notifier).join(channel.id);
    });
    // 加入不了多半是頻道剛被刪掉，清單再抓一次。
    if (!joined && mounted) unawaited(ref.read(channelListProvider.notifier).load());
    if (mounted) setState(() => _joining.remove(channel.id));
  }

  @override
  Widget build(BuildContext context) {
    final all = ref.watch(channelListProvider.select((s) => s.public));
    final channels = [
      for (final c in all)
        if (c.name.toLowerCase().contains(_search) || (c.description ?? '').toLowerCase().contains(_search)) c,
    ];
    return ChatDialog(
      title: '瀏覽頻道',
      height: 560,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(OideaSpace.space5, 0, OideaSpace.space5, OideaSpace.space2),
            child: TextField(
              autofocus: true,
              onChanged: (text) => setState(() => _search = text.trim().toLowerCase()),
              decoration: const InputDecoration(
                hintText: '找頻道',
                prefixIcon: Icon(Icons.search),
                isDense: true,
              ),
            ),
          ),
          SizedBox(height: 2, child: _refreshing ? const LinearProgressIndicator(minHeight: 2) : null),
          Expanded(
            child: channels.isEmpty
                ? Center(
                    child: Text(
                      _refreshing && _search.isEmpty
                          ? '載入中…'
                          : _search.isEmpty
                              ? '還沒有公開頻道'
                              : '找不到「$_search」',
                      style: OideaType.body.copyWith(color: context.mutedText),
                    ),
                  )
                : ListView.builder(
                    itemCount: channels.length,
                    itemBuilder: (context, i) => _row(channels[i]),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _row(Channel c) => ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: OideaSpace.space5),
        title: Text(c.title, style: OideaType.body.copyWith(fontWeight: FontWeight.w600)),
        subtitle: Text(
          ['${c.memberCount} 人', if (c.description != null) c.description!].join('　'),
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: OideaType.caption.copyWith(color: context.mutedText),
        ),
        trailing: c.isMember
            ? Text('已加入', style: OideaType.bodySm.copyWith(color: context.mutedText))
            : OutlinedButton(
                onPressed: _joining.contains(c.id) ? null : () => _join(c),
                child: Text('加入', semanticsLabel: '加入 ${c.title}'),
              ),
        onTap: () => Navigator.pop(context, c.id),
      );
}

class _NewDmDialog extends ConsumerStatefulWidget {
  const _NewDmDialog();

  @override
  ConsumerState<_NewDmDialog> createState() => _NewDmDialogState();
}

class _NewDmDialogState extends ConsumerState<_NewDmDialog> {
  Set<String> _selected = const {};
  bool _busy = false;
  String? _error;

  Future<void> _open() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final channel = await ref.read(channelListProvider.notifier).openDm(_selected.toList());
      if (!mounted) return;
      final router = GoRouter.of(context);
      Navigator.pop(context);
      router.go(chatLink(channel.id));
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = apiErrorMessage(e, fallback: '私訊打不開，請再試一次');
      });
    }
  }

  @override
  Widget build(BuildContext context) => ChatDialog(
        title: '開私訊',
        height: 560,
        actions: [
          FilledButton(
            onPressed: _selected.isEmpty || _busy ? null : _open,
            child: Text(_selected.length > 1 ? '跟 ${_selected.length} 個人一起聊' : '開始聊'),
          ),
        ],
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: _PeopleList(
                selected: _selected,
                max: 7,
                onChanged: (ids) => setState(() => _selected = ids),
              ),
            ),
            if (_error != null) Padding(padding: _formPadding, child: InlineError(_error!)),
          ],
        ),
      );
}

class _AddMembersDialog extends ConsumerStatefulWidget {
  const _AddMembersDialog({required this.channel, required this.isNew});

  final Channel channel;

  /// 剛建好頻道，可以先跳過。
  final bool isNew;

  @override
  ConsumerState<_AddMembersDialog> createState() => _AddMembersDialogState();
}

class _AddMembersDialogState extends ConsumerState<_AddMembersDialog> {
  Set<String> _selected = const {};
  bool _busy = false;
  String? _error;

  Future<void> _add() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final id = widget.channel.id;
    try {
      await ref.read(chatApiProvider).addMembers(id, _selected.toList());
      ref.invalidate(channelDetailProvider(id));
      if (mounted) Navigator.pop(context, _selected.length);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = apiErrorMessage(e, fallback: '加入失敗，請再試一次');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final detail = ref.watch(channelDetailProvider(widget.channel.id));
    return ChatDialog(
      title: '把同事加入 ${widget.channel.title}',
      height: 560,
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: Text(widget.isNew ? '先不用' : '取消'),
        ),
        FilledButton(
          onPressed: _selected.isEmpty || _busy ? null : _add,
          child: Text(_selected.isEmpty ? '加入' : '加入 ${_selected.length} 個人'),
        ),
      ],
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: detail.when(
              skipLoadingOnReload: true,
              skipLoadingOnRefresh: true,
              skipError: true,
              loading: () => const LoadingWidget(),
              error: (e, _) => AppErrorWidget(
                message: apiErrorMessage(e, fallback: '成員名單載入失敗'),
                onRetry: () => ref.invalidate(channelDetailProvider(widget.channel.id)),
              ),
              data: (detail) => _PeopleList(
                exclude: {for (final m in detail.members) m.user.id},
                selected: _selected,
                onChanged: (ids) => setState(() => _selected = ids),
              ),
            ),
          ),
          if (_error != null) Padding(padding: _formPadding, child: InlineError(_error!)),
        ],
      ),
    );
  }
}

/// 從全公司的人裡挑，自己不會出現。
class _PeopleList extends ConsumerWidget {
  const _PeopleList({required this.selected, required this.onChanged, this.exclude = const {}, this.max = 50});

  final Set<String> selected;
  final ValueChanged<Set<String>> onChanged;
  final Set<String> exclude;
  final int max;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final me = ref.watch(chatScopeProvider)?.userId;
    final people = ref.watch(workspacePeopleProvider);
    return ref.watch(workspaceMembersProvider).when(
          skipLoadingOnReload: true,
          skipLoadingOnRefresh: true,
          skipError: people.isNotEmpty,
          loading: () => const LoadingWidget(),
          error: (e, _) => AppErrorWidget(
            message: apiErrorMessage(e, fallback: '同事名單載入失敗'),
            onRetry: () => ref.invalidate(workspaceMembersProvider),
          ),
          data: (_) => PeoplePicker(
            people: [for (final u in people) if (u.id != me && !exclude.contains(u.id)) u],
            selected: selected,
            onChanged: onChanged,
            max: max,
            autofocus: true,
          ),
        );
  }
}

class _DetailsDialog extends ConsumerWidget {
  const _DetailsDialog({required this.channelId});
  final String channelId;

  Future<void> _leave(BuildContext context, WidgetRef ref, Channel c) async {
    final sure = await confirm(
      context,
      title: '離開 ${c.title}',
      message: c.type == ChannelType.private ? '離開之後要有人再把你加入，才看得到這個頻道。' : '離開之後不會再收到這個頻道的訊息，隨時可以再加入。',
      action: '離開',
    );
    if (!sure || !context.mounted) return;
    // 成功後頻道從清單拿掉，這個對話框會自己關上。
    await tryAction(context, () => ref.read(channelListProvider.notifier).leave(c.id), fallback: '離開失敗，請再試一次');
  }

  Future<void> _delete(BuildContext context, WidgetRef ref, Channel c) async {
    final sure = await confirm(
      context,
      title: '刪除 ${c.title}',
      message: '頻道和裡面的訊息所有人都會看不到，而且沒辦法復原。',
      action: '刪除頻道',
      danger: true,
    );
    if (!sure || !context.mounted) return;
    await tryAction(context, () => ref.read(channelListProvider.notifier).delete(c.id), fallback: '刪除失敗，請再試一次');
  }

  Future<void> _remove(BuildContext context, WidgetRef ref, Channel c, ChatUser user) async {
    final sure = await confirm(
      context,
      title: '移出 ${user.displayName}',
      message: '${user.displayName} 不會再收到 ${c.title} 的訊息。',
      action: '移出',
    );
    if (!sure || !context.mounted) return;
    await tryAction(context, fallback: '移出失敗，請再試一次', () async {
      await ref.read(chatApiProvider).removeMember(c.id, user.id);
      ref.invalidate(channelDetailProvider(c.id));
    });
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final route = ModalRoute.of(context);
    // 自己離開、被移出或頻道被刪掉：連同疊在上面的確認視窗一起關掉。
    ref.listen(channelListProvider.select((s) => s.byId(channelId)?.isMember ?? false), (was, now) {
      if (was != true || now || route == null || !route.isActive) return;
      Navigator.of(context)
        ..popUntil((r) => r == route)
        ..pop();
    });
    final c = ref.watch(channelListProvider.select((s) => s.byId(channelId)));
    final detail = ref.watch(channelDetailProvider(channelId));
    if (c == null) return const ChatDialog(title: '頻道', child: Padding(padding: _formPadding, child: Text('找不到這個頻道')));

    final canLeave = !c.isDm && !c.isDefault && c.isMember;
    final canDelete = !c.isDm && !c.isDefault && c.canManage;
    return ChatDialog(
      title: c.title,
      height: 600,
      actions: [
        if (canLeave) OutlinedButton(onPressed: () => _leave(context, ref, c), child: const Text('離開頻道')),
        if (canDelete)
          TextButton(
            style: TextButton.styleFrom(foregroundColor: context.dangerText),
            onPressed: () => _delete(context, ref, c),
            child: const Text('刪除頻道'),
          ),
      ],
      child: detail.when(
        skipLoadingOnReload: true,
        skipLoadingOnRefresh: true,
        skipError: true,
        loading: () => const LoadingWidget(),
        error: (e, _) => AppErrorWidget(
          message: apiErrorMessage(e, fallback: '成員名單載入失敗'),
          onRetry: () => ref.invalidate(channelDetailProvider(channelId)),
        ),
        data: (detail) => _content(context, ref, c, detail.members),
      ),
    );
  }

  Widget _content(BuildContext context, WidgetRef ref, Channel c, List<ChannelMember> members) {
    final me = ref.watch(chatScopeProvider)?.userId;
    final sorted = [...members]..sort((a, b) {
        if (a.isAdmin != b.isAdmin) return a.isAdmin ? -1 : 1;
        return a.user.displayName.compareTo(b.user.displayName);
      });
    return CustomScrollView(
      slivers: [
        if (!c.isDm) SliverToBoxAdapter(child: _about(context, c)),
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(OideaSpace.space5, OideaSpace.space2, OideaSpace.space3, 0),
            child: Row(
              children: [
                Expanded(
                  child: Text('成員 ${members.length}', style: OideaType.bodySm.copyWith(fontWeight: FontWeight.w600)),
                ),
                if (c.isMember && !c.isDm)
                  TextButton.icon(
                    icon: const Icon(Icons.person_add_alt, size: OideaSize.iconSm),
                    label: const Text('加入同事'),
                    onPressed: () => showAddMembersDialog(context, c),
                  ),
              ],
            ),
          ),
        ),
        SliverList.builder(
          itemCount: sorted.length,
          itemBuilder: (context, i) {
            final m = sorted[i];
            final isMe = m.user.id == me;
            return ListTile(
              dense: true,
              contentPadding: const EdgeInsets.only(left: OideaSpace.space5, right: OideaSpace.space3),
              leading: PresenceAvatar(user: m.user),
              title: Text('${m.user.displayName}${isMe ? '（你）' : ''}', style: OideaType.body),
              subtitle: Text(
                ['@${m.user.username}', if (m.isAdmin && !c.isDm) '頻道管理員'].join('　'),
                style: OideaType.caption.copyWith(color: context.mutedText),
              ),
              trailing: c.canManage && !isMe && !c.isDm && !c.isDefault
                  ? TextButton(
                      onPressed: () => _remove(context, ref, c, m.user),
                      child: Text('移出', semanticsLabel: '移出 ${m.user.displayName}'),
                    )
                  : null,
              onTap: isMe ? null : () => showUserCard(context, ref, m.user.id),
            );
          },
        ),
      ],
    );
  }

  Widget _about(BuildContext context, Channel c) {
    final muted = OideaType.body.copyWith(color: context.mutedText);
    return Padding(
      padding: const EdgeInsets.fromLTRB(OideaSpace.space5, 0, OideaSpace.space3, OideaSpace.space2),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  c.isDefault
                      ? '全公司的人都在這裡'
                      : c.type == ChannelType.private
                          ? '私人頻道，只有成員看得到'
                          : '公開頻道，公司裡的人都能加入',
                  style: OideaType.caption.copyWith(color: context.mutedText),
                ),
                if (c.topic != null) ...[const SizedBox(height: OideaSpace.space1), Text(c.topic!, style: OideaType.body)],
                const SizedBox(height: OideaSpace.space1),
                Text(c.description ?? '還沒有說明', style: c.description == null ? muted : OideaType.body),
              ],
            ),
          ),
          if (c.canManage)
            TextButton.icon(
              icon: const Icon(Icons.edit_outlined, size: OideaSize.iconSm),
              label: const Text('編輯'),
              onPressed: () => showDialog<void>(context: context, builder: (_) => _EditChannelDialog(channel: c)),
            ),
        ],
      ),
    );
  }
}
