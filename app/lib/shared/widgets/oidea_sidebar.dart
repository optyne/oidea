import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/network/api_client.dart';
import '../../core/network/api_error.dart';
import '../../core/platform/physical_keyboard.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/theme_mode_provider.dart';
import '../../features/auth/providers/auth_provider.dart';
import '../../features/chat/state/channel_list.dart';
import '../../features/notifications/providers/notifications_provider.dart';
import '../../features/search/presentation/widgets/command_palette.dart';
import '../../features/shortcuts/presentation/widgets/shortcuts_cheatsheet.dart';
import '../../features/workspace/providers/workspace_provider.dart';
import '../../features/workspace/workspace_slug.dart';
import '../../features/workspace/workspace_storage.dart';
import '../navigation/nav_items.dart';
import 'common_widgets.dart';
import 'count_badge.dart';

const double kOideaSidebarExpanded = 240;
const double kOideaSidebarCollapsed = 64;

/// 側欄是否收合（呼應 prototype 的 layout: expanded / collapsed）。
final sidebarCollapsedProvider = StateProvider<bool>((ref) => false);

/// 對應 prototype 的 OideaSidebar：深色、頂端 workspace switcher、中段搜尋、通知與導覽、
/// 底端設定/主題/使用者。
///
/// 手機上放在抽屜裡（[inDrawer]）：不能收合，點了要去的地方就把抽屜關上。
class OideaSidebar extends ConsumerWidget {
  const OideaSidebar({super.key, this.location = '', this.inDrawer = false});

  /// 目前的網址路徑，用來標出人在哪一項。
  final String location;
  final bool inDrawer;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final collapsed = !inDrawer && ref.watch(sidebarCollapsedProvider);
    final chat = ref.watch(chatBadgeProvider);
    final notifications = ref.watch(unreadNotificationCountProvider);

    void go(String route) {
      if (inDrawer) Scaffold.maybeOf(context)?.closeDrawer();
      context.go(route);
    }

    final content = Material(
      color: OideaTokens.sidebarBg,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _WorkspaceSwitcher(collapsed: collapsed),
          Container(height: 1, color: OideaTokens.sidebarDivider),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.symmetric(vertical: OideaSpace.space2),
              children: [
                _SidebarItem(
                  icon: Icons.search,
                  label: '搜尋',
                  hint: !hasPhysicalKeyboard
                      ? null
                      : defaultTargetPlatform == TargetPlatform.macOS
                          ? '⌘ K'
                          : 'Ctrl K',
                  collapsed: collapsed,
                  onTap: () => showCommandPalette(context),
                ),
                _SidebarItem(
                  icon: Icons.notifications_none_outlined,
                  label: '通知',
                  count: notifications,
                  urgent: true,
                  active: location == '/notifications',
                  collapsed: collapsed,
                  onTap: () => go('/notifications'),
                ),
                const SizedBox(height: OideaSpace.space2),
                for (final item in ref.watch(navItemsProvider))
                  _SidebarItem(
                    icon: item.icon,
                    label: item.label,
                    count: item == chatNavItem ? chat.count : 0,
                    urgent: chat.mentioned,
                    active: item.matches(location),
                    collapsed: collapsed,
                    onTap: () => go(item.route),
                  ),
              ],
            ),
          ),
          Container(height: 1, color: OideaTokens.sidebarDivider),
          _BottomArea(collapsed: collapsed, canCollapse: !inDrawer, go: go),
        ],
      ),
    );
    if (inDrawer) return content;

    final width = collapsed ? kOideaSidebarCollapsed : kOideaSidebarExpanded;
    return AnimatedContainer(
      duration: const Duration(milliseconds: 200),
      curve: Curves.easeOutCubic,
      width: width,
      // 內容一次就排成最後的寬度，收合的動畫途中不會擠壞。
      child: ClipRect(
        child: OverflowBox(
          alignment: Alignment.topLeft,
          minWidth: width,
          maxWidth: width,
          child: content,
        ),
      ),
    );
  }
}

class _WorkspaceSwitcher extends ConsumerWidget {
  final bool collapsed;
  const _WorkspaceSwitcher({required this.collapsed});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final workspacesAsync = ref.watch(workspacesProvider);
    final currentId = ref.watch(currentWorkspaceIdProvider);

    final list = workspacesAsync.value ?? const [];
    final maps = list.cast<Map<String, dynamic>>();
    Map<String, dynamic>? current;
    for (final w in maps) {
      if (w['id'] == currentId) {
        current = w;
        break;
      }
    }
    final name = (current?['name'] as String?) ?? 'Oidea';
    final initials = _initialsOf(name);
    final people = ref.watch(workspaceMembersProvider).valueOrNull?.length ?? 0;
    void openMenu() => _showMenu(context, ref, maps, currentId);

    return Padding(
      padding: EdgeInsets.symmetric(
        horizontal: collapsed ? 8 : 14,
        vertical: OideaSpace.space3,
      ),
      child: Semantics(
        button: true,
        label: '$name，切換工作空間',
        onTap: openMenu,
        excludeSemantics: true,
        child: InkWell(
          borderRadius: BorderRadius.circular(OideaRadius.md),
          onTap: openMenu,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space2, vertical: OideaSpace.space15),
            child: Row(
              children: [
                Container(
                  width: 30,
                  height: 30,
                  decoration: BoxDecoration(
                    color: OideaTokens.accent,
                    borderRadius: BorderRadius.circular(OideaRadius.md),
                  ),
                  alignment: Alignment.center,
                  child: Text(
                    initials,
                    style: const TextStyle(
                      color: Colors.white,
                      fontSize: OideaFontSize.size11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.5,
                    ),
                  ),
                ),
                if (!collapsed) ...[
                  const SizedBox(width: OideaSpace.space25),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: OideaFontSize.size13,
                            fontWeight: FontWeight.w600,
                            height: 1.3,
                          ),
                        ),
                        if (people > 0)
                          Text(
                            '$people 位成員',
                            style: const TextStyle(
                              color: OideaTokens.sidebarTextDim,
                              fontSize: OideaFontSize.size12,
                              height: 1.2,
                            ),
                          ),
                      ],
                    ),
                  ),
                  const Icon(Icons.keyboard_arrow_down, size: 14, color: Color(0x66FFFFFF)),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  String _initialsOf(String name) {
    final trimmed = name.trim();
    if (trimmed.isEmpty) return 'OI';
    final parts = trimmed.split(RegExp(r'\s+'));
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    final s = trimmed.replaceAll(RegExp(r'[^A-Za-z0-9]'), '');
    if (s.length >= 2) return s.substring(0, 2).toUpperCase();
    return (s.isEmpty ? trimmed.substring(0, 1) : s).toUpperCase().padRight(2, 'I');
  }

  void _showMenu(
    BuildContext context,
    WidgetRef ref,
    List<Map<String, dynamic>> maps,
    String? currentId,
  ) {
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: const Color(0xFF1A1A2E),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Padding(
              padding: EdgeInsets.all(OideaSpace.space4),
              child: Text(
                '切換工作空間',
                style: TextStyle(color: Colors.white, fontSize: OideaFontSize.size14, fontWeight: FontWeight.w600),
              ),
            ),
            if (maps.isEmpty)
              const Padding(
                padding: EdgeInsets.all(OideaSpace.space4),
                child: Text('尚無工作空間', style: TextStyle(color: Colors.white70)),
              ),
            ...maps.map((w) {
              final id = w['id'] as String;
              final wname = w['name'] as String? ?? id;
              final selected = id == currentId;
              return ListTile(
                leading: Container(
                  width: 28,
                  height: 28,
                  decoration: BoxDecoration(
                    color: OideaTokens.accent,
                    borderRadius: BorderRadius.circular(7),
                  ),
                  alignment: Alignment.center,
                  child: Text(
                    _initialsOf(wname),
                    style: const TextStyle(
                      color: Colors.white,
                      fontSize: OideaFontSize.size10,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                title: Text(wname, style: const TextStyle(color: Colors.white, fontSize: OideaFontSize.size13)),
                trailing: selected ? const Icon(Icons.check, color: OideaTokens.accent) : null,
                onTap: () async {
                  Navigator.pop(ctx);
                  ref.read(currentWorkspaceIdProvider.notifier).state = id;
                  await WorkspaceStorage.write(id);
                },
              );
            }),
            const Divider(color: Color(0x14FFFFFF), height: 1),
            ListTile(
              leading: const Icon(Icons.add, color: Colors.white70),
              title: const Text('新增工作空間', style: TextStyle(color: Colors.white70, fontSize: OideaFontSize.size13)),
              onTap: () {
                Navigator.pop(ctx);
                _showCreateWorkspaceDialog(context, ref);
              },
            ),
          ],
        ),
      ),
    );
  }

  static Future<void> _showCreateWorkspaceDialog(BuildContext context, WidgetRef ref) async {
    final nameController = TextEditingController();
    final rootContext = context;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('建立工作空間'),
        content: TextField(
          controller: nameController,
          autofocus: true,
          decoration: const InputDecoration(labelText: '名稱', hintText: '例如：我的團隊'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
          FilledButton(
            onPressed: () async {
              final name = nameController.text.trim();
              if (name.isEmpty) return;
              Navigator.pop(ctx);
              await _createWorkspaceWithRetries(rootContext, ref, name);
            },
            child: const Text('建立'),
          ),
        ],
      ),
    );
    nameController.dispose();
  }

  static Future<void> _createWorkspaceWithRetries(
    BuildContext context,
    WidgetRef ref,
    String name,
  ) async {
    final api = ref.read(apiClientProvider);
    final messenger = ScaffoldMessenger.maybeOf(context);
    var slug = workspaceSlugFromName(name);
    for (var attempt = 0; attempt < 5; attempt++) {
      if (attempt > 0) {
        slug = workspaceSlugFromName(
          name,
          randomSuffix: '${DateTime.now().millisecondsSinceEpoch % 100000}',
        );
      }
      try {
        final created = await api.createWorkspace({'name': name, 'slug': slug});
        final id = created['id'] as String?;
        if (id == null) throw StateError('missing id');
        ref.invalidate(workspacesProvider);
        ref.read(currentWorkspaceIdProvider.notifier).state = id;
        await WorkspaceStorage.write(id);
        return;
      } on DioException catch (e) {
        final code = e.response?.statusCode;
        if (code == 409 || code == 400) continue;
        messenger?.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: '建立失敗，請稍後再試'))));
        return;
      } catch (_) {
        messenger?.showSnackBar(const SnackBar(content: Text('建立失敗，請稍後再試')));
        return;
      }
    }
    messenger?.showSnackBar(const SnackBar(content: Text('建立失敗：請稍後再試或換個名稱')));
  }
}

/// 側欄的一列。收合時只剩圖示，名稱改用滑過的提示與語意標籤。
class _SidebarItem extends StatelessWidget {
  const _SidebarItem({
    required this.icon,
    required this.label,
    required this.collapsed,
    required this.onTap,
    this.active = false,
    this.count = 0,
    this.urgent = false,
    this.hint,
  });

  final IconData icon;
  final String label;
  final bool collapsed;
  final VoidCallback onTap;
  final bool active;

  /// 未讀數，0 就不顯示。
  final int count;
  final bool urgent;

  /// 右邊的小字（快捷鍵）。
  final String? hint;

  @override
  Widget build(BuildContext context) {
    final fg = active ? Colors.white : OideaTokens.sidebarText;
    final badge = count == 0 ? null : CountBadge(count, urgent: urgent, onDark: true);
    final radius = BorderRadius.circular(7);

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space2, vertical: 1),
      child: Semantics(
        button: true,
        selected: active,
        label: count == 0 ? label : '$label，$count 則未讀',
        onTap: onTap,
        excludeSemantics: true,
        child: Tooltip(
          message: collapsed ? label : '',
          child: Material(
            color: active ? OideaTokens.sidebarItemActive : Colors.transparent,
            borderRadius: radius,
            child: InkWell(
              borderRadius: radius,
              hoverColor: OideaTokens.sidebarItemHover,
              onTap: onTap,
              child: SizedBox(
                height: 34,
                child: collapsed
                    ? Stack(
                        alignment: Alignment.center,
                        children: [
                          Icon(icon, size: 18, color: fg),
                          if (badge != null) Positioned(top: 0, right: 0, child: badge),
                        ],
                      )
                    : Row(
                        children: [
                          // active indicator bar
                          if (active)
                            Container(
                              width: 3,
                              height: 18,
                              decoration: const BoxDecoration(
                                color: OideaTokens.accent,
                                borderRadius: BorderRadius.horizontal(right: Radius.circular(2)),
                              ),
                            ),
                          SizedBox(width: active ? 9 : 12),
                          Icon(icon, size: 18, color: fg),
                          const SizedBox(width: OideaSpace.space25),
                          Expanded(
                            child: Text(
                              label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: OideaFontSize.size13,
                                color: fg,
                                fontWeight: active ? FontWeight.w500 : FontWeight.w400,
                              ),
                            ),
                          ),
                          if (hint != null)
                            Text(
                              hint!,
                              style: const TextStyle(fontSize: OideaFontSize.size12, color: OideaTokens.sidebarTextDim),
                            ),
                          if (badge != null) badge,
                          const SizedBox(width: OideaSpace.space2),
                        ],
                      ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _BottomArea extends ConsumerWidget {
  const _BottomArea({required this.collapsed, required this.canCollapse, required this.go});

  final bool collapsed;
  final bool canCollapse;
  final void Function(String route) go;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final themeMode = ref.watch(themeModeProvider);
    final auth = ref.watch(authStateProvider);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final name = auth.displayName ?? auth.email ?? '我';
    void openProfile() => _showProfileSheet(context, ref, auth);

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: OideaSpace.space2),
      child: Column(
        children: [
          // 提醒
          _SidebarItem(
            icon: Icons.alarm,
            label: '提醒',
            collapsed: collapsed,
            onTap: () => go('/reminders'),
          ),
          // 快捷鍵
          if (hasPhysicalKeyboard)
            _SidebarItem(
              icon: Icons.keyboard_outlined,
              label: '快捷鍵',
              collapsed: collapsed,
              onTap: () => showShortcutsCheatsheet(context),
            ),
          // 主題切換
          _SidebarItem(
            icon: isDark ? Icons.wb_sunny_outlined : Icons.dark_mode_outlined,
            label: isDark ? '亮色模式' : '暗色模式',
            collapsed: collapsed,
            onTap: () {
              final next = isDark ? ThemeMode.light : ThemeMode.dark;
              // 保留 system 的語意：若目前是 system，直接切到相反色
              ref.read(themeModeProvider.notifier).setMode(
                    themeMode == ThemeMode.system
                        ? (isDark ? ThemeMode.light : ThemeMode.dark)
                        : next,
                  );
            },
          ),
          if (canCollapse)
            _SidebarItem(
              icon: collapsed ? Icons.keyboard_double_arrow_right : Icons.keyboard_double_arrow_left,
              label: collapsed ? '展開側欄' : '收合側欄',
              collapsed: collapsed,
              onTap: () => ref.read(sidebarCollapsedProvider.notifier).state = !collapsed,
            ),
          Container(
            height: 1,
            margin: const EdgeInsets.symmetric(horizontal: OideaSpace.space4, vertical: OideaSpace.space1),
            color: OideaTokens.sidebarDivider,
          ),
          // 使用者
          Semantics(
            button: true,
            label: '$name，個人設定',
            onTap: openProfile,
            excludeSemantics: true,
            child: InkWell(
              hoverColor: OideaTokens.sidebarItemHover,
              onTap: openProfile,
              child: Padding(
                padding: EdgeInsets.symmetric(
                  horizontal: collapsed ? 0 : 14,
                  vertical: OideaSpace.space2,
                ),
                child: Row(
                  mainAxisAlignment:
                      collapsed ? MainAxisAlignment.center : MainAxisAlignment.start,
                  children: [
                    Stack(
                      clipBehavior: Clip.none,
                      children: [
                        Container(
                          width: 28,
                          height: 28,
                          decoration: const BoxDecoration(
                            shape: BoxShape.circle,
                            gradient: LinearGradient(
                              colors: [OideaTokens.accent, OideaTokens.accent2],
                              begin: Alignment.topLeft,
                              end: Alignment.bottomRight,
                            ),
                          ),
                          alignment: Alignment.center,
                          child: Text(
                            _avatarInitials(name),
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: OideaFontSize.size11,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                        Positioned(
                          right: 0,
                          bottom: 0,
                          child: Container(
                            width: 8,
                            height: 8,
                            decoration: BoxDecoration(
                              color: const Color(0xFF10B981),
                              shape: BoxShape.circle,
                              border: Border.all(color: OideaTokens.sidebarBg, width: 1.5),
                            ),
                          ),
                        ),
                      ],
                    ),
                    if (!collapsed) ...[
                      const SizedBox(width: OideaSpace.space25),
                      Expanded(
                        child: Text(
                          name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: OideaTokens.sidebarText,
                            fontSize: OideaFontSize.size12,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  static String _avatarInitials(String name) {
    final s = name.trim();
    if (s.isEmpty) return '?';
    return s.substring(0, 1).toUpperCase();
  }

  void _showProfileSheet(BuildContext context, WidgetRef ref, AuthState auth) {
    final nameController = TextEditingController(text: auth.displayName ?? '');
    final problem = ValueNotifier<String?>(null);
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => Padding(
        padding: EdgeInsets.only(
          left: 24,
          right: 24,
          top: 24,
          bottom: MediaQuery.viewInsetsOf(ctx).bottom + 24,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                UserAvatar(
                  name: auth.displayName ?? '?',
                  avatarUrl: auth.avatarUrl,
                  radius: 28,
                ),
                const SizedBox(width: OideaSpace.space4),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        auth.displayName ?? '未設定名稱',
                        style: const TextStyle(fontWeight: FontWeight.bold, fontSize: OideaFontSize.size16),
                      ),
                      if (auth.email != null)
                        Text(
                          auth.email!,
                          style: TextStyle(color: Colors.grey.shade600, fontSize: OideaFontSize.size13),
                        ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: OideaSpace.space6),
            ValueListenableBuilder(
              valueListenable: problem,
              builder: (_, errorText, __) => TextField(
                controller: nameController,
                decoration: InputDecoration(
                  labelText: '顯示名稱',
                  errorText: errorText,
                  border: const OutlineInputBorder(),
                  isDense: true,
                ),
              ),
            ),
            const SizedBox(height: OideaSpace.space3),
            FilledButton(
              onPressed: () async {
                final newName = nameController.text.trim();
                if (newName.isEmpty) return;
                try {
                  await ref.read(apiClientProvider).updateUserProfile({'displayName': newName});
                  await ref.read(authStateProvider.notifier).reloadProfile();
                  if (ctx.mounted) {
                    Navigator.pop(ctx);
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(content: Text('已更新顯示名稱')),
                    );
                  }
                } catch (e) {
                  // 提示列會被這張卡片蓋住，所以寫在欄位下面。
                  if (ctx.mounted) problem.value = apiErrorMessage(e, fallback: '更新失敗，請再試一次');
                }
              },
              child: const Text('更新名稱'),
            ),
            const SizedBox(height: OideaSpace.space2),
            OutlinedButton.icon(
              icon: const Icon(Icons.badge_outlined),
              label: const Text('我的資料'),
              onPressed: () {
                Navigator.pop(ctx);
                go('/profile');
              },
            ),
            const Divider(height: 32),
            _ThemeModeRow(),
            const Divider(height: 32),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(
                foregroundColor: Colors.red,
                side: const BorderSide(color: Colors.red),
              ),
              icon: const Icon(Icons.logout),
              label: const Text('登出'),
              onPressed: () async {
                Navigator.pop(ctx);
                await ref.read(authStateProvider.notifier).logout();
              },
            ),
          ],
        ),
      ),
    ).then((_) => nameController.dispose());
  }
}

/// 主題模式切換（System / Light / Dark）
class _ThemeModeRow extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mode = ref.watch(themeModeProvider);
    return Row(
      children: [
        const Icon(Icons.palette_outlined, size: 18),
        const SizedBox(width: OideaSpace.space2),
        const Text('主題', style: TextStyle(fontWeight: FontWeight.w500)),
        const Spacer(),
        SegmentedButton<ThemeMode>(
          segments: const [
            ButtonSegment(
              value: ThemeMode.system,
              icon: Icon(Icons.brightness_auto, size: 16),
              tooltip: '跟隨系統',
            ),
            ButtonSegment(
              value: ThemeMode.light,
              icon: Icon(Icons.light_mode_outlined, size: 16),
              tooltip: '淺色',
            ),
            ButtonSegment(
              value: ThemeMode.dark,
              icon: Icon(Icons.dark_mode_outlined, size: 16),
              tooltip: '深色',
            ),
          ],
          selected: {mode},
          showSelectedIcon: false,
          onSelectionChanged: (sel) {
            ref.read(themeModeProvider.notifier).setMode(sel.first);
          },
          style: const ButtonStyle(visualDensity: VisualDensity.compact),
        ),
      ],
    );
  }
}
