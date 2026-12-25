import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/network/api_client.dart';
import '../../../../core/network/api_error.dart';
import '../../../../core/theme/app_theme.dart';
import '../../data/chat_api.dart';
import '../../models/chat_models.dart';
import '../../state/channel_list.dart';
import '../../state/chat_scope.dart';
import '../chat_ui.dart';

/// 轉發到其他頻道。
Future<void> showForwardDialog(BuildContext context, ChatMessage message) async {
  final count = await showDialog<int>(context: context, builder: (_) => _ForwardDialog(message: message));
  if (count != null && context.mounted) showNotice(context, '已轉發到 $count 個地方');
}

class _ForwardDialog extends ConsumerStatefulWidget {
  const _ForwardDialog({required this.message});
  final ChatMessage message;

  @override
  ConsumerState<_ForwardDialog> createState() => _ForwardDialogState();
}

class _ForwardDialogState extends ConsumerState<_ForwardDialog> {
  final Set<String> _selected = {};
  String _search = '';
  String? _error;
  bool _busy = false;

  Future<void> _send() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(chatApiProvider)
          .forward(channelIds: _selected.toList(), content: widget.message.content ?? '');
      if (mounted) Navigator.pop(context, _selected.length);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = apiErrorMessage(e, fallback: '轉發失敗，請再試一次');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final list = ref.watch(channelListProvider);
    final targets = [
      for (final c in [...list.joined, ...list.directMessages])
        if (c.id != widget.message.channelId && c.title.toLowerCase().contains(_search)) c,
    ];
    return ChatDialog(
      title: '轉發到其他頻道',
      height: 520,
      actions: [
        FilledButton(
          onPressed: _selected.isEmpty || _busy ? null : _send,
          child: Text(_selected.isEmpty ? '轉發' : '轉發到 ${_selected.length} 個地方'),
        ),
      ],
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space5),
            child: Text(
              widget.message.plainText,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: OideaType.bodySm.copyWith(color: context.mutedText),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(
                OideaSpace.space5, OideaSpace.space2, OideaSpace.space5, OideaSpace.space2),
            child: TextField(
              autofocus: true,
              onChanged: (text) => setState(() => _search = text.trim().toLowerCase()),
              decoration: const InputDecoration(
                hintText: '找頻道或私訊',
                prefixIcon: Icon(Icons.search),
                isDense: true,
              ),
            ),
          ),
          Expanded(
            child: targets.isEmpty
                ? Center(child: Text('沒有可以轉發的地方', style: OideaType.body.copyWith(color: context.mutedText)))
                : ListView(
                    children: [
                      for (final c in targets)
                        CheckboxListTile(
                          value: _selected.contains(c.id),
                          dense: true,
                          contentPadding: const EdgeInsets.symmetric(horizontal: OideaSpace.space5),
                          title: Text(c.title, style: OideaType.body),
                          onChanged: _busy
                              ? null
                              : (on) => setState(() => on! ? _selected.add(c.id) : _selected.remove(c.id)),
                        ),
                    ],
                  ),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space5),
              child: InlineError(_error!),
            ),
        ],
      ),
    );
  }
}

/// 把訊息變成某個專案的任務。
Future<void> showConvertToTaskDialog(BuildContext context, ChatMessage message) async {
  final route = await showDialog<String>(context: context, builder: (_) => _ConvertDialog(message: message));
  if (route == null || !context.mounted) return;
  final router = GoRouter.of(context);
  showNotice(context, '已建立任務', action: SnackBarAction(label: '查看', onPressed: () => router.go(route)));
}

class _ConvertDialog extends ConsumerStatefulWidget {
  const _ConvertDialog({required this.message});
  final ChatMessage message;

  @override
  ConsumerState<_ConvertDialog> createState() => _ConvertDialogState();
}

typedef _Choice = ({String id, String name});

class _ConvertDialogState extends ConsumerState<_ConvertDialog> {
  static const _maxTitle = 200;

  late final _title = TextEditingController(text: _firstLine(widget.message.plainText));
  List<_Choice>? _projects;
  List<_Choice> _columns = const [];
  String? _projectId;
  String? _columnId;
  String? _error;
  bool _busy = false;

  static String _firstLine(String text) {
    final line = text.split('\n').firstWhere((l) => l.trim().isNotEmpty, orElse: () => '').trim();
    return line.length > _maxTitle ? line.substring(0, _maxTitle) : line;
  }

  static List<_Choice> _choices(Object? list) => [
        if (list is List)
          for (final e in list)
            if (e is Map && e['id'] is String) (id: e['id'] as String, name: '${e['name'] ?? '未命名'}'),
      ];

  @override
  void initState() {
    super.initState();
    _loadProjects();
  }

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<void> _loadProjects() async {
    setState(() => _error = null);
    try {
      final workspaceId = ref.read(chatScopeProvider)?.workspaceId ?? '';
      final projects = _choices(await ref.read(apiClientProvider).getProjects(workspaceId));
      if (!mounted) return;
      setState(() => _projects = projects);
      if (projects.isNotEmpty) await _pickProject(projects.first.id);
    } catch (e) {
      if (mounted) setState(() => _error = apiErrorMessage(e, fallback: '專案載入失敗，請稍後再試'));
    }
  }

  Future<void> _pickProject(String id) async {
    setState(() {
      _projectId = id;
      _columns = const [];
      _columnId = null;
      _error = null;
    });
    try {
      final project = await ref.read(apiClientProvider).getProject(id);
      if (!mounted || _projectId != id) return; // 又改選別的專案了
      setState(() {
        _columns = _choices(project['columns']);
        _columnId = _columns.firstOrNull?.id;
        if (_columns.isEmpty) _error = '這個專案還沒有欄位，請先到看板建立';
      });
    } catch (e) {
      if (mounted && _projectId == id) {
        setState(() => _error = apiErrorMessage(e, fallback: '欄位載入失敗，請稍後再試'));
      }
    }
  }

  Future<void> _create() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final task = await ref.read(apiClientProvider).convertMessageToTask(
            widget.message.id,
            projectId: _projectId!,
            columnId: _columnId!,
            title: _title.text.trim(),
          );
      if (mounted) Navigator.pop(context, '/projects/board/$_projectId/task/${task['id']}');
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = apiErrorMessage(e, fallback: '建立任務失敗，請再試一次');
      });
    }
  }

  Widget _dropdown(String label, List<_Choice> choices, String? value, ValueChanged<String> onPicked) =>
      DropdownButtonFormField<String>(
        key: ValueKey('$label $value ${choices.length}'),
        initialValue: value,
        isExpanded: true,
        decoration: InputDecoration(labelText: label),
        items: [
          for (final c in choices)
            DropdownMenuItem(value: c.id, child: Text(c.name, overflow: TextOverflow.ellipsis)),
        ],
        onChanged: _busy ? null : (id) => onPicked(id!),
      );

  @override
  Widget build(BuildContext context) {
    final projects = _projects;
    final ready = !_busy && _projectId != null && _columnId != null && _title.text.trim().isNotEmpty;
    return ChatDialog(
      title: '轉成任務',
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
        FilledButton(onPressed: ready ? _create : null, child: const Text('建立任務')),
      ],
      child: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space5, vertical: OideaSpace.space1),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextField(
              controller: _title,
              maxLength: _maxTitle,
              decoration: const InputDecoration(labelText: '任務名稱'),
              onChanged: (_) => setState(() {}),
            ),
            if (projects == null && _error == null)
              const Padding(
                padding: EdgeInsets.all(OideaSpace.space4),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (projects == null)
              TextButton(onPressed: _loadProjects, child: const Text('重試'))
            else if (projects.isEmpty)
              Text('還沒有專案，請先到「專案」建立一個。', style: OideaType.body.copyWith(color: context.mutedText))
            else ...[
              const SizedBox(height: OideaSpace.space2),
              _dropdown('專案', projects, _projectId, _pickProject),
              const SizedBox(height: OideaSpace.space3),
              _dropdown('欄位', _columns, _columnId, (id) => setState(() => _columnId = id)),
            ],
            if (_error != null) ...[
              const SizedBox(height: OideaSpace.space3),
              InlineError(_error!),
            ],
          ],
        ),
      ),
    );
  }
}
