import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/network/api_client.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../workspace/providers/workspace_provider.dart';
import '../../providers/whiteboard_provider.dart';
import '../../../../core/theme/app_theme.dart';
import '../widgets/board_actions.dart';

/// 工作空間裡的所有白板。點一個就直接進畫布。
class WhiteboardHomePage extends ConsumerWidget {
  const WhiteboardHomePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final workspacesAsync = ref.watch(workspacesProvider);
    final workspaceId = ref.watch(currentWorkspaceIdProvider);

    if (workspacesAsync.isLoading) {
      return Scaffold(
        appBar: AppBar(title: const Text('白板')),
        body: const LoadingWidget(),
      );
    }
    final list = workspacesAsync.value ?? [];
    if (list.isNotEmpty && workspaceId == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('白板')),
        body: const LoadingWidget(),
      );
    }
    if (workspaceId == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('白板')),
        body: const Center(
          child: Padding(
            padding: EdgeInsets.all(OideaSpace.space6),
            child: Text('請在頂端建立或選擇工作空間', textAlign: TextAlign.center),
          ),
        ),
      );
    }

    final boardsAsync = ref.watch(whiteboardsProvider(workspaceId));
    void create() => _create(context, ref, workspaceId);

    return Scaffold(
      appBar: AppBar(
        title: const Text('白板'),
        actions: [
          // 放在標題列：右下角是整個 App 的搜尋按鈕，疊在一起會按不到
          FilledButton.icon(onPressed: create, icon: const Icon(Icons.add), label: const Text('新增白板')),
          const SizedBox(width: OideaSpace.space4),
        ],
      ),
      body: boardsAsync.when(
        loading: () => const LoadingWidget(),
        error: (_, __) => AppErrorWidget(
          message: '白板列表讀取失敗，請確認網路後再試一次。',
          onRetry: () => ref.invalidate(whiteboardsProvider(workspaceId)),
        ),
        data: (boards) {
          if (boards.isEmpty) {
            return EmptyStateWidget(
              icon: Icons.draw_outlined,
              title: '還沒有白板',
              subtitle: '白板可以畫流程圖、貼圖片、寫筆記。\n同一個工作空間的人都能打開，一起畫。',
              action: FilledButton.icon(
                onPressed: create,
                icon: const Icon(Icons.add),
                label: const Text('建立第一個白板'),
              ),
            );
          }
          return GridView.builder(
            padding: const EdgeInsets.all(OideaSpace.space4),
            gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
              maxCrossAxisExtent: 320,
              mainAxisExtent: 240,
              crossAxisSpacing: OideaSpace.space4,
              mainAxisSpacing: OideaSpace.space4,
            ),
            itemCount: boards.length,
            itemBuilder: (context, index) => _BoardCard(board: boards[index] as Map<String, dynamic>),
          );
        },
      ),
    );
  }

  Future<void> _create(BuildContext context, WidgetRef ref, String workspaceId) async {
    final messenger = ScaffoldMessenger.of(context);
    final title = await askBoardTitle(context, heading: '新增白板', action: '建立並開始畫', ifEmpty: '未命名白板');
    if (title == null || !context.mounted) return;
    try {
      final board = await ref.read(apiClientProvider).createWhiteboard({
        'workspaceId': workspaceId,
        'title': title,
      });
      if (!context.mounted) return;
      ref.invalidate(whiteboardsProvider(workspaceId));
      context.go('/whiteboard/canvas/${board['id']}');
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('白板沒有建立成功，請再試一次')));
    }
  }
}

class _BoardCard extends ConsumerWidget {
  const _BoardCard({required this.board});

  final Map<String, dynamic> board;

  String get _id => board['id'] as String;
  String get _title => board['title'] as String? ?? '';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final updatedAt = DateTime.tryParse(board['updatedAt'] as String? ?? '');
    final pageCount = board['pageCount'] as int? ?? 1;
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => context.go('/whiteboard/canvas/$_id'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: BoardThumbnail(
                url: board['thumbnailUrl'] as String?,
                onExpired: () => ref.invalidate(whiteboardsProvider),
              ),
            ),
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.fromLTRB(OideaSpace.space3, OideaSpace.space2, 0, OideaSpace.space2),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _title,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: OideaSpace.space05),
                        Text(
                          [
                            if (updatedAt != null) '更新於 ${boardTimeLabel(updatedAt, DateTime.now())}',
                            if (pageCount > 1) '$pageCount 頁',
                          ].join('・'),
                          style: OideaType.caption.copyWith(color: scheme.onSurfaceVariant),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ],
                    ),
                  ),
                  PopupMenuButton<Future<void> Function(BuildContext, WidgetRef)>(
                    tooltip: '更多',
                    itemBuilder: (_) => [
                      PopupMenuItem(value: _rename, child: const Text('改名')),
                      PopupMenuItem(value: _delete, child: const Text('刪除')),
                    ],
                    onSelected: (action) => action(context, ref),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _rename(BuildContext context, WidgetRef ref) async {
    final title = await askBoardTitle(context, heading: '白板改名', action: '改名', initial: _title);
    if (title == null || title == _title || !context.mounted) return;
    await _run(context, ref, (api) => api.renameWhiteboard(_id, title), failed: '沒有改名成功，請再試一次');
  }

  Future<void> _delete(BuildContext context, WidgetRef ref) async {
    final confirmed = await confirmDelete(
      context,
      title: '刪除白板',
      message: '確定要刪除「$_title」嗎？\n白板是大家共用的，刪除後工作空間裡的人都看不到。',
    );
    if (!confirmed || !context.mounted) return;
    await _run(context, ref, (api) => api.deleteWhiteboard(_id), failed: '沒有刪除成功，請再試一次');
  }

  Future<void> _run(
    BuildContext context,
    WidgetRef ref,
    Future<void> Function(ApiClient api) request, {
    required String failed,
  }) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await request(ref.read(apiClientProvider));
    } catch (_) {
      messenger.showSnackBar(SnackBar(content: Text(failed)));
    }
    // 失敗也重抓：可能是別人剛好先刪掉了
    if (context.mounted) ref.invalidate(whiteboardsProvider);
  }
}

/// 更新時間：今天、昨天寫到幾點幾分，更早只寫日期。
@visibleForTesting
String boardTimeLabel(DateTime updatedAt, DateTime now) {
  final time = updatedAt.toLocal();
  final today = now.toLocal();
  int day(DateTime t) => DateTime.utc(t.year, t.month, t.day).millisecondsSinceEpoch ~/ Duration.millisecondsPerDay;
  String two(int n) => n.toString().padLeft(2, '0');

  final clock = '${two(time.hour)}:${two(time.minute)}';
  final date = '${time.month} 月 ${time.day} 日';
  return switch (day(today) - day(time)) {
    // 伺服器的時鐘可能快一點點
    <= 0 => '今天 $clock',
    1 => '昨天 $clock',
    _ when time.year == today.year => date,
    _ => '${time.year} 年 $date',
  };
}
