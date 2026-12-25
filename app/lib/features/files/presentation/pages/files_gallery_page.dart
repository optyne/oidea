import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/network/api_client.dart';
import '../../../../core/network/api_error.dart';
import '../../../../shared/feedback.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../auth/providers/auth_provider.dart';
import '../../../chat/models/chat_models.dart';
import '../../../chat/state/channel_list.dart';
import '../../../workspace/providers/workspace_provider.dart';
import '../../file_links.dart';
import '../../open_file.dart';
import '../../../../core/theme/app_theme.dart';

/// Notion/Affine 風格的工作空間檔案庫。按類別篩選、關鍵字搜尋、網格或清單檢視，
/// 點圖片開全螢幕預覽、點其他檔案開新分頁。
class FilesGalleryPage extends ConsumerStatefulWidget {
  const FilesGalleryPage({super.key});

  @override
  ConsumerState<FilesGalleryPage> createState() => _FilesGalleryPageState();
}

enum _FileKind { all, image, pdf, doc, video, audio, other }
enum _ViewMode { grid, list }

class _FilesGalleryPageState extends ConsumerState<FilesGalleryPage> {
  _FileKind _kind = _FileKind.all;
  _ViewMode _view = _ViewMode.grid;
  String _search = '';
  Timer? _searchDebounce;

  List<Map<String, dynamic>> _items = [];
  int _total = 0;
  bool _loading = false;
  bool _uploading = false;
  String? _error;

  /// 第幾次載入。換篩選換得很快時，慢回來的舊結果不要蓋掉新的。
  int _turn = 0;

  /// null = 「所有檔案」；"" = 根目錄；其它 = 特定資料夾（含子資料夾）。
  String? _selectedFolder; // null = 全部
  List<String> _folders = []; // 完整 flat list（含所有前綴），來自 API

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _fetchFolders();
      _fetch();
    });
  }

  Future<void> _fetchFolders() async {
    final wsId = ref.read(currentWorkspaceIdProvider);
    if (wsId == null) return;
    try {
      final list = await ref.read(apiClientProvider).listFileFolders(wsId);
      if (!mounted) return;
      setState(() {
        _folders = list.whereType<String>().toList();
      });
    } catch (_) {
      // 資料夾列出失敗不擋主畫面；只是樹會變空
    }
  }

  @override
  void dispose() {
    _searchDebounce?.cancel();
    super.dispose();
  }

  String _kindToApi(_FileKind k) => switch (k) {
        _FileKind.all => 'all',
        _FileKind.image => 'image',
        _FileKind.pdf => 'pdf',
        _FileKind.doc => 'doc',
        _FileKind.video => 'video',
        _FileKind.audio => 'audio',
        _FileKind.other => 'other',
      };

  Future<void> _fetch() async {
    final wsId = ref.read(currentWorkspaceIdProvider);
    if (wsId == null) {
      setState(() {
        _error = '請先選擇工作空間';
        _items = [];
        _total = 0;
      });
      return;
    }
    final turn = ++_turn;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await ref.read(apiClientProvider).browseWorkspaceFiles(
            wsId,
            type: _kindToApi(_kind),
            search: _search,
            limit: 100,
            folderPath: _selectedFolder, // null = 忽略
          );
      final items = (res['items'] as List? ?? [])
          .whereType<Map>()
          .map((m) => Map<String, dynamic>.from(m))
          .toList();
      if (!mounted || turn != _turn) return;
      setState(() {
        _items = items;
        _total = (res['total'] as int?) ?? items.length;
        _loading = false;
      });
    } catch (e) {
      if (!mounted || turn != _turn) return;
      setState(() {
        _error = apiErrorMessage(e, fallback: '檔案載入失敗，請再試一次');
        _loading = false;
      });
    }
  }

  void _onSearchChanged(String v) {
    _search = v;
    _searchDebounce?.cancel();
    _searchDebounce = Timer(const Duration(milliseconds: 350), _fetch);
  }

  Future<void> _uploadFile() async {
    final wsId = ref.read(currentWorkspaceIdProvider);
    if (wsId == null) return;
    final picked = await FilePicker.platform.pickFiles(withData: true);
    if (picked == null || picked.files.isEmpty) return;
    final file = picked.files.first;
    final tooLarge = uploadTooLargeMessage(file.size, limit: ref.read(maxUploadBytesProvider));
    if (tooLarge != null) {
      if (mounted) showNotice(context, tooLarge);
      return;
    }
    final bytes = file.bytes;
    if (bytes == null) return;
    setState(() => _uploading = true);
    try {
      await ref.read(apiClientProvider).uploadFile(
            workspaceId: wsId,
            bytes: bytes,
            fileName: file.name,
            // 上傳到當前選中的資料夾（若為「全部」則上傳到根）
            folderPath: (_selectedFolder ?? '').isEmpty ? null : _selectedFolder,
          );
      await _fetch();
      await _fetchFolders();
    } catch (e) {
      if (mounted) showNotice(context, apiErrorMessage(e, fallback: '上傳失敗，請再試一次'));
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _deleteFile(Map<String, dynamic> item) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('刪除檔案'),
        content: Text('確定刪除「${item['fileName']}」？'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('刪除'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).deleteFile(item['id'] as String);
      await _fetch();
    } catch (e) {
      if (mounted) showNotice(context, apiErrorMessage(e, fallback: '刪除失敗，請再試一次'));
    }
  }

  void _openFile(Map<String, dynamic> item, {bool download = false}) => tryAction(
        context,
        () => openFile(context, ChatFile.fromJson(item), download: download),
        fallback: '檔案打不開，請再試一次',
      );

  /// 已經為了哪些過期的網址重抓過；同一個網址只重抓一次。
  final Set<String> _refetchedFor = {};

  /// 縮圖載不出來：簽章網址過期了的話，重抓清單換新的網址。
  void _onThumbnailError(ChatFile file) {
    final url = file.url;
    if (url == null || !isFileUrlExpired(url) || !_refetchedFor.add(url)) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _fetch();
    });
  }

  /// 後端只讓上傳的人，或工作空間的擁有者與管理員刪除。
  bool _canDelete(Map<String, dynamic> item) {
    final me = ref.read(authStateProvider).userId;
    if (item['uploaderId'] == me) return true;
    final members = ref.read(workspaceMembersProvider).valueOrNull ?? const [];
    return members.any((m) => m.user.id == me && (m.role == 'owner' || m.role == 'admin'));
  }

  Widget _itemMenu(Map<String, dynamic> item, {double? iconSize}) => PopupMenuButton<VoidCallback>(
        tooltip: '「${item['fileName']}」的更多動作',
        padding: EdgeInsets.zero,
        iconSize: iconSize,
        onSelected: (action) => action(),
        itemBuilder: (_) => [
          PopupMenuItem(value: () => _openFile(item, download: true), child: const Text('下載')),
          PopupMenuItem(value: () => _moveFile(item), child: const Text('移動到資料夾…')),
          if (_canDelete(item))
            PopupMenuItem(
              value: () => _deleteFile(item),
              child: const Text('刪除', style: TextStyle(color: Colors.red)),
            ),
        ],
      );

  @override
  Widget build(BuildContext context) {
    // 先問好後端的上傳上限，選檔案的時候就有。
    ref.watch(maxUploadBytesProvider);
    ref.watch(workspaceMembersProvider); // 先載入，打開選單時才知道能不能刪除
    final isWide = MediaQuery.sizeOf(context).width > 760;
    final mainPane = Column(
      children: [
        _buildToolbar(),
        _buildFilterStrip(),
        Expanded(
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : _error != null
                  ? AppErrorWidget(message: _error!, onRetry: _fetch)
                  : _items.isEmpty
                      ? _emptyState()
                      : RefreshIndicator(
                          onRefresh: _fetch,
                          child: _view == _ViewMode.grid ? _buildGrid() : _buildList(),
                        ),
        ),
      ],
    );
    return Scaffold(
      body: isWide
          ? Row(
              children: [
                SizedBox(width: 240, child: _buildFolderSidebar()),
                const VerticalDivider(width: 1),
                Expanded(child: mainPane),
              ],
            )
          : mainPane,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _uploading ? null : _uploadFile,
        icon: _uploading
            ? const SizedBox(
                width: OideaSpace.space4,
                height: 16,
                child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
              )
            : const Icon(Icons.upload_file),
        label: Text(_uploading ? '上傳中…' : '上傳檔案'),
      ),
    );
  }

  Widget _buildFolderSidebar() {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 12, 8),
          child: Row(
            children: [
              const Text('資料夾',
                  style: TextStyle(fontSize: OideaFontSize.size14, fontWeight: FontWeight.w700)),
              const Spacer(),
              IconButton(
                tooltip: '新增資料夾',
                iconSize: 18,
                icon: const Icon(Icons.create_new_folder_outlined),
                onPressed: _createFolder,
              ),
            ],
          ),
        ),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space15),
            children: [
              _folderTile(
                label: '全部檔案',
                icon: Icons.inbox_outlined,
                isSelected: _selectedFolder == null,
                onTap: () => _selectFolder(null),
              ),
              _folderTile(
                label: '未分類（根）',
                icon: Icons.folder_off_outlined,
                isSelected: _selectedFolder == '',
                onTap: () => _selectFolder(''),
              ),
              const Divider(height: 16),
              for (final f in _folders)
                _folderTile(
                  label: _folderDisplayLabel(f),
                  icon: Icons.folder_outlined,
                  depth: f.split('/').length - 1,
                  isSelected: _selectedFolder == f,
                  onTap: () => _selectFolder(f),
                ),
              if (_folders.isEmpty)
                Padding(
                  padding: const EdgeInsets.all(OideaSpace.space4),
                  child: Text(
                    '還沒有資料夾\n上傳時或點「新增資料夾」即可建立',
                    style: TextStyle(fontSize: OideaFontSize.size11, color: Colors.grey.shade600),
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }

  String _folderDisplayLabel(String p) {
    final parts = p.split('/');
    return parts.last;
  }

  Widget _folderTile({
    required String label,
    required IconData icon,
    required bool isSelected,
    required VoidCallback onTap,
    int depth = 0,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(6),
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 1),
        padding: EdgeInsets.fromLTRB(10 + depth * 14.0, 6, 10, 6),
        decoration: BoxDecoration(
          color: isSelected
              ? Theme.of(context).colorScheme.primaryContainer.withValues(alpha: 0.35)
              : null,
          borderRadius: BorderRadius.circular(6),
        ),
        child: Row(
          children: [
            Icon(icon, size: 16, color: Colors.grey.shade700),
            const SizedBox(width: OideaSpace.space2),
            Expanded(
              child: Text(
                label,
                style: const TextStyle(fontSize: OideaFontSize.size13),
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
      ),
    );
  }

  void _selectFolder(String? path) {
    setState(() => _selectedFolder = path);
    _fetch();
  }

  Future<void> _createFolder() async {
    final ctrl = TextEditingController(
      text: _selectedFolder == null || _selectedFolder!.isEmpty
          ? ''
          : '$_selectedFolder/',
    );
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('新增資料夾'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(
            labelText: '路徑（用 / 分隔層級）',
            hintText: '例：work/2026/Q2',
            border: OutlineInputBorder(),
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, ctrl.text.trim()),
            child: const Text('建立'),
          ),
        ],
      ),
    );
    ctrl.dispose();
    if (name == null || name.isEmpty) return;
    // 資料夾是虛擬的 —— 沒有實體紀錄。只把 UI 端的選中路徑設到這裡，下次上傳自動塞。
    // 也加進 _folders 讓側欄立刻顯示。
    final clean = name.replaceAll(RegExp(r'^/+|/+$'), '').replaceAll(RegExp(r'/+'), '/');
    if (clean.isEmpty) return;
    final expanded = <String>{};
    final segments = clean.split('/');
    for (var i = 1; i <= segments.length; i++) {
      expanded.add(segments.sublist(0, i).join('/'));
    }
    setState(() {
      _folders = ({..._folders, ...expanded}).toList()..sort();
      _selectedFolder = clean;
    });
    _fetch();
  }

  Future<void> _moveFile(Map<String, dynamic> item) async {
    final ctrl = TextEditingController(
      text: (item['folderPath'] as String?) ?? '',
    );
    final newPath = await showDialog<String?>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('移動到資料夾'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            TextField(
              controller: ctrl,
              autofocus: true,
              decoration: const InputDecoration(
                labelText: '路徑（留空 = 移到根）',
                hintText: 'work/2026',
                border: OutlineInputBorder(),
              ),
            ),
            if (_folders.isNotEmpty) ...[
              const SizedBox(height: OideaSpace.space2),
              const Text('已存在', style: TextStyle(fontSize: OideaFontSize.size11, color: Colors.grey)),
              const SizedBox(height: OideaSpace.space1),
              SizedBox(
                height: 120,
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final f in _folders)
                      ListTile(
                        dense: true,
                        visualDensity: VisualDensity.compact,
                        leading: const Icon(Icons.folder_outlined, size: 16),
                        title: Text(f, style: const TextStyle(fontSize: OideaFontSize.size12)),
                        onTap: () => Navigator.pop(ctx, f),
                      ),
                  ],
                ),
              ),
            ],
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, ctrl.text.trim()),
            child: const Text('移動'),
          ),
        ],
      ),
    );
    ctrl.dispose();
    if (newPath == null) return; // cancel
    try {
      await ref.read(apiClientProvider).moveFileToFolder(
            item['id'] as String,
            newPath.isEmpty ? null : newPath,
          );
      await _fetch();
      await _fetchFolders();
    } catch (e) {
      if (mounted) showNotice(context, apiErrorMessage(e, fallback: '移動失敗，請再試一次'));
    }
  }

  Widget _buildToolbar() {
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
      child: Row(
        children: [
          const Text('檔案庫', style: TextStyle(fontSize: OideaFontSize.size22, fontWeight: FontWeight.w700)),
          const SizedBox(width: OideaSpace.space3),
          if (_total > 0)
            Text('共 $_total 筆', style: TextStyle(color: Colors.grey.shade600, fontSize: OideaFontSize.size13)),
          const SizedBox(width: OideaSpace.space3),
          Expanded(
            child: Align(
              alignment: Alignment.centerRight,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 240),
                child: TextField(
                  decoration: InputDecoration(
                    hintText: '搜尋檔名…',
                    prefixIcon: const Icon(Icons.search, size: 18),
                    isDense: true,
                    contentPadding: const EdgeInsets.symmetric(vertical: OideaSpace.space25),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(OideaRadius.md)),
                  ),
                  onChanged: _onSearchChanged,
                ),
              ),
            ),
          ),
          const SizedBox(width: OideaSpace.space2),
          IconButton(
            tooltip: _view == _ViewMode.grid ? '清單檢視' : '網格檢視',
            icon: Icon(_view == _ViewMode.grid ? Icons.view_list : Icons.grid_view),
            onPressed: () => setState(() => _view = _view == _ViewMode.grid ? _ViewMode.list : _ViewMode.grid),
          ),
          IconButton(
            tooltip: '重新載入',
            icon: const Icon(Icons.refresh),
            onPressed: _fetch,
          ),
        ],
      ),
    );
  }

  Widget _buildFilterStrip() {
    const labels = {
      _FileKind.all: '全部',
      _FileKind.image: '圖片',
      _FileKind.pdf: 'PDF',
      _FileKind.doc: '文件',
      _FileKind.video: '影片',
      _FileKind.audio: '音訊',
      _FileKind.other: '其它',
    };
    return SizedBox(
      height: OideaSpace.space10,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space4),
        children: [
          for (final k in _FileKind.values)
            Padding(
              padding: const EdgeInsets.only(right: OideaSpace.space15),
              child: ChoiceChip(
                label: Text(labels[k]!),
                selected: _kind == k,
                onSelected: (_) {
                  setState(() => _kind = k);
                  _fetch();
                },
              ),
            ),
        ],
      ),
    );
  }

  Widget _emptyState() {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.folder_open_outlined, size: 64, color: Colors.grey.shade400),
          const SizedBox(height: OideaSpace.space3),
          Text(
            _search.isNotEmpty ? '找不到符合的檔案' : '目前還沒有檔案',
            style: TextStyle(color: Colors.grey.shade600, fontSize: OideaFontSize.size15),
          ),
          const SizedBox(height: OideaSpace.space2),
          if (_search.isEmpty)
            TextButton.icon(
              icon: const Icon(Icons.upload_file),
              label: const Text('上傳第一個檔案'),
              onPressed: _uploadFile,
            ),
        ],
      ),
    );
  }

  Widget _buildGrid() {
    return GridView.builder(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
      gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
        maxCrossAxisExtent: 180,
        mainAxisSpacing: 12,
        crossAxisSpacing: 12,
        childAspectRatio: 0.85,
      ),
      itemCount: _items.length,
      itemBuilder: (_, i) => _gridTile(_items[i]),
    );
  }

  Widget _gridTile(Map<String, dynamic> item) {
    final file = ChatFile.fromJson(item);
    final mime = file.fileType;
    final thumbnail = isPreviewableImage(mime) ? fileOpenUrl(file.url) : null;
    return InkWell(
      onTap: () => _openFile(item),
      borderRadius: BorderRadius.circular(OideaRadius.md),
      child: Container(
        decoration: BoxDecoration(
          border: Border.all(color: Colors.grey.shade300),
          borderRadius: BorderRadius.circular(OideaRadius.md),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: ClipRRect(
                borderRadius: const BorderRadius.vertical(top: Radius.circular(8)),
                child: Container(
                  color: fileColor(mime).withValues(alpha: 0.08),
                  child: thumbnail != null
                      ? Image.network(
                          thumbnail,
                          fit: BoxFit.cover,
                          errorBuilder: (_, __, ___) {
                            _onThumbnailError(file);
                            return _iconPlaceholder(mime);
                          },
                          loadingBuilder: (_, child, p) =>
                              p == null ? child : _iconPlaceholder(mime),
                        )
                      : _iconPlaceholder(mime),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 6, 4, 6),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          file.fileName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: OideaFontSize.size12, fontWeight: FontWeight.w500),
                        ),
                        Text(
                          formatFileSize(file.fileSize),
                          style: TextStyle(fontSize: OideaFontSize.size10, color: Colors.grey.shade600),
                        ),
                      ],
                    ),
                  ),
                  _itemMenu(item, iconSize: 16),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _iconPlaceholder(String mime) {
    return Center(
      child: Icon(fileIcon(mime), size: 42, color: fileColor(mime)),
    );
  }

  Widget _buildList() {
    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
      itemCount: _items.length,
      separatorBuilder: (_, __) => const Divider(height: 1),
      itemBuilder: (_, i) {
        final item = _items[i];
        final file = ChatFile.fromJson(item);
        final mime = file.fileType;
        final uploader = item['uploader'] as Map?;
        final channel = item['channel'] as Map?;
        return ListTile(
          leading: Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: fileColor(mime).withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(OideaRadius.md),
            ),
            child: Icon(fileIcon(mime), color: fileColor(mime)),
          ),
          title: Text(
            file.fileName,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          subtitle: Text(
            [
              formatFileSize(file.fileSize),
              if (uploader?['displayName'] != null) '上傳者：${uploader!['displayName']}',
              if (channel?['displayName'] != null) '在「${channel!['displayName']}」',
            ].join(' · '),
            style: TextStyle(fontSize: OideaFontSize.size11, color: Colors.grey.shade600),
          ),
          trailing: _itemMenu(item),
          onTap: () => _openFile(item),
        );
      },
    );
  }
}
