import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/network/api_client.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../providers/whiteboard_provider.dart';
import '../widgets/board_actions.dart';

/// 管理一個白板的頁：換順序、刪除、新增（iPad 可以加手寫頁）。
/// 平常打開白板直接進畫布，不會經過這裡。
class WhiteboardPagesPage extends ConsumerWidget {
  const WhiteboardPagesPage({super.key, required this.boardId});

  final String boardId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final board = ref.watch(whiteboardProvider(boardId)).valueOrNull;
    final pagesAsync = ref.watch(whiteboardPagesProvider(boardId));

    return Scaffold(
      appBar: AppBar(
        title: Text(board?['title'] as String? ?? '白板'),
        // 放在標題列：右下角是整個 App 的搜尋按鈕，疊在一起會按不到
        actions: [_AddPageButton(boardId: boardId), const SizedBox(width: OideaSpace.space4)],
      ),
      body: pagesAsync.when(
        loading: () => const LoadingWidget(),
        error: (error, _) => AppErrorWidget(
          message: whiteboardErrorMessage(error),
          onRetry: () => ref.invalidate(whiteboardPagesProvider(boardId)),
        ),
        data: (pages) {
          if (pages.isEmpty) {
            return const Center(child: Text('還沒有頁面 —— 按「新增頁」開始畫'));
          }
          return GridView.builder(
            padding: const EdgeInsets.all(OideaSpace.space4),
            gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
              maxCrossAxisExtent: 220,
              mainAxisSpacing: OideaSpace.space4,
              crossAxisSpacing: OideaSpace.space4,
              childAspectRatio: 1,
            ),
            itemCount: pages.length,
            itemBuilder: (context, i) => _PageCard(
              boardId: boardId,
              page: pages[i] as Map<String, dynamic>,
              index: i,
              count: pages.length,
            ),
          );
        },
      ),
    );
  }
}

void _openPage(BuildContext context, String boardId, Map<String, dynamic> page) {
  final path = page['format'] == 'excalidraw' ? 'excalidraw' : 'pencil';
  context.go('/whiteboard/$path/$boardId/${page['id']}');
}

class _AddPageButton extends ConsumerWidget {
  const _AddPageButton({required this.boardId});

  final String boardId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!canEditHandwriting) {
      return FilledButton.icon(
        onPressed: () => _add(context, ref, 'excalidraw'),
        icon: const Icon(Icons.add),
        label: const Text('新增頁'),
      );
    }
    return MenuAnchor(
      menuChildren: [
        MenuItemButton(
          leadingIcon: const Icon(Icons.draw),
          onPressed: () => _add(context, ref, 'pencilkit'),
          child: const Text('手寫頁（Apple Pencil）'),
        ),
        MenuItemButton(
          leadingIcon: const Icon(Icons.devices),
          onPressed: () => _add(context, ref, 'excalidraw'),
          child: const Text('畫布頁（所有裝置都能編輯）'),
        ),
      ],
      builder: (context, menu, _) => FilledButton.icon(
        onPressed: () => menu.isOpen ? menu.close() : menu.open(),
        icon: const Icon(Icons.add),
        label: const Text('新增頁'),
      ),
    );
  }

  Future<void> _add(BuildContext context, WidgetRef ref, String format) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final page = await ref.read(apiClientProvider).createWhiteboardPage(boardId, format: format);
      if (!context.mounted) return;
      ref.invalidate(whiteboardPagesProvider(boardId));
      _openPage(context, boardId, page);
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('沒有新增成功，請再試一次')));
    }
  }
}

enum _PageAction { forward, back, delete }

class _PageCard extends ConsumerWidget {
  const _PageCard({required this.boardId, required this.page, required this.index, required this.count});

  final String boardId;
  final Map<String, dynamic> page;
  final int index;
  final int count;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _openPage(context, boardId, page),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: Stack(
                fit: StackFit.expand,
                children: [
                  BoardThumbnail(
                    url: page['thumbnailUrl'] as String?,
                    onExpired: () => ref.invalidate(whiteboardPagesProvider(boardId)),
                  ),
                  if (page['format'] == 'excalidraw')
                    Positioned(
                      top: OideaSpace.space1,
                      right: OideaSpace.space1,
                      child: Tooltip(
                        message: '所有裝置皆可編輯',
                        child: Icon(Icons.devices,
                            size: OideaSize.iconSm, color: Theme.of(context).colorScheme.primary),
                      ),
                    ),
                ],
              ),
            ),
            const Divider(height: 1),
            Row(
              children: [
                const SizedBox(width: OideaSpace.space3),
                Expanded(child: Text('第 ${index + 1} 頁', style: OideaType.caption)),
                PopupMenuButton<_PageAction>(
                  tooltip: '更多',
                  itemBuilder: (_) => [
                    PopupMenuItem(value: _PageAction.forward, enabled: index > 0, child: const Text('往前移')),
                    PopupMenuItem(
                        value: _PageAction.back, enabled: index < count - 1, child: const Text('往後移')),
                    const PopupMenuItem(value: _PageAction.delete, child: Text('刪除此頁')),
                  ],
                  onSelected: (action) => _run(context, ref, action),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _run(BuildContext context, WidgetRef ref, _PageAction action) async {
    final api = ref.read(apiClientProvider);
    final messenger = ScaffoldMessenger.of(context);
    final id = page['id'] as String;
    if (action == _PageAction.delete) {
      final confirmed = await confirmDelete(
        context,
        title: '刪除第 ${index + 1} 頁',
        message: '確定要刪除這一頁嗎？\n白板是大家共用的，刪除後其他人也看不到這一頁。',
      );
      if (!confirmed) return;
    }
    try {
      if (action == _PageAction.delete) {
        await api.deleteWhiteboardPage(boardId, id);
      } else {
        // 用最新的順序來排：別人可能剛加了頁或換過順序
        final ids = [
          for (final p in await api.getWhiteboardPages(boardId)) (p as Map<String, dynamic>)['id'] as String,
        ];
        final from = ids.indexOf(id);
        final to = action == _PageAction.forward ? from - 1 : from + 1;
        if (from >= 0 && to >= 0 && to < ids.length) {
          ids
            ..removeAt(from)
            ..insert(to, id);
          await api.reorderWhiteboardPages(boardId, ids);
        }
      }
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('沒有成功，請再試一次')));
    }
    if (!context.mounted) return;
    ref.invalidate(whiteboardPagesProvider(boardId));
    // 白板列表的縮圖是第一頁
    ref.invalidate(whiteboardsProvider);
  }
}
