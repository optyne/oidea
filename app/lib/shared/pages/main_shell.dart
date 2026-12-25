import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/theme/app_theme.dart';
import '../../features/chat/state/channel_list.dart';
import '../../features/chat/state/desktop_notifier.dart';
import '../../features/chat/state/reading.dart';
import '../../features/search/presentation/widgets/command_palette.dart';
import '../../features/shortcuts/presentation/widgets/shortcuts_cheatsheet.dart';
import '../../features/workspace/providers/workspace_provider.dart';
import '../navigation/nav_items.dart';
import '../widgets/count_badge.dart';
import '../widgets/oidea_sidebar.dart';

/// 對齊 prototype 的主視覺骨架：左側深色 `OideaSidebar` + 右側圓角內容卡。
/// 窄畫面（< 600）自動 fallback 到底部 NavigationBar，避免手機被 sidebar 吃掉。
class MainShell extends ConsumerWidget {
  /// 目前的網址路徑，側欄與底部導覽用它標出人在哪一項。
  final String location;
  final Widget child;
  const MainShell({super.key, this.location = '', required this.child});

  /// 寬度低於此值才走底部 NavigationBar 的窄版。
  /// 原本是 720 對手機太嚴格,很多瀏覽器視窗(split view、小螢幕)都被切到窄版 → 看不到側欄。
  static const double _mobileBreakpoint = 600;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 不管人在哪一頁，聊天的桌面通知與已讀都照常運作。
    ref.watch(desktopNotifierProvider);
    ref.watch(readMarkerProvider);
    ref.watch(workspaceRemovalProvider);

    final width = MediaQuery.sizeOf(context).width;
    final isCompact = width < _mobileBreakpoint;
    // 內容自成一塊語意：裡面的 Navigator 會遮掉「同一塊裡先畫的東西」，
    // 不隔開的話，讀屏軟體就完全讀不到側欄。
    final content = Semantics(container: true, explicitChildNodes: true, child: child);

    return Shortcuts(
      shortcuts: const <ShortcutActivator, Intent>{
        SingleActivator(LogicalKeyboardKey.keyK, control: true): _OpenCommandPaletteIntent(),
        SingleActivator(LogicalKeyboardKey.keyK, meta: true): _OpenCommandPaletteIntent(),
        SingleActivator(LogicalKeyboardKey.slash, control: true): _OpenShortcutsIntent(),
        SingleActivator(LogicalKeyboardKey.slash, meta: true): _OpenShortcutsIntent(),
      },
      child: Actions(
        actions: <Type, Action<Intent>>{
          _OpenCommandPaletteIntent: CallbackAction<_OpenCommandPaletteIntent>(
            onInvoke: (_) {
              showCommandPalette(context);
              return null;
            },
          ),
          _OpenShortcutsIntent: CallbackAction<_OpenShortcutsIntent>(
            onInvoke: (_) {
              showShortcutsCheatsheet(context);
              return null;
            },
          ),
        },
        child: Focus(
          autofocus: true,
          child: isCompact
              ? _CompactShell(location: location, child: content)
              : _WideShell(location: location, child: content),
        ),
      ),
    );
  }
}

/// 寬版 —— prototype 主要視覺：深色 sidebar + 圓角內容卡。
class _WideShell extends StatelessWidget {
  final String location;
  final Widget child;
  const _WideShell({required this.location, required this.child});

  @override
  Widget build(BuildContext context) {
    final contentBg = Theme.of(context).scaffoldBackgroundColor;

    return Scaffold(
      backgroundColor: OideaTokens.sidebarBg,
      body: Row(
        children: [
          OideaSidebar(location: location),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(0, 6, 0, 6),
              child: ClipRRect(
                borderRadius: const BorderRadius.horizontal(left: Radius.circular(12)),
                child: Container(
                  color: contentBg,
                  child: child,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 窄版（手機） —— 底部導覽與側欄用同一份清單；側欄整個放在抽屜裡。
class _CompactShell extends ConsumerWidget {
  final String location;
  final Widget child;
  const _CompactShell({required this.location, required this.child});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final items = ref.watch(navItemsProvider);
    final badge = ref.watch(chatBadgeProvider);
    // 通知、個人資料這些頁不在導覽裡，那時哪一項都不亮。
    final current = items.indexWhere((item) => item.matches(location));

    Widget icon(NavItem item, IconData data) {
      final count = item == chatNavItem ? badge.count : 0;
      if (count == 0) return Icon(data);
      return Stack(
        clipBehavior: Clip.none,
        children: [
          Icon(data, semanticLabel: '$count 則未讀'),
          Positioned(left: 14, top: -6, child: CountBadge(count, urgent: badge.mentioned)),
        ],
      );
    }

    return Scaffold(
      drawer: Drawer(
        backgroundColor: OideaTokens.sidebarBg,
        child: SafeArea(child: OideaSidebar(location: location, inDrawer: true)),
      ),
      body: child,
      bottomNavigationBar: NavigationBar(
        selectedIndex: current < 0 ? 0 : current,
        indicatorColor: current < 0 ? Colors.transparent : null,
        onDestinationSelected: (index) => context.go(items[index].route),
        destinations: [
          for (final item in items)
            NavigationDestination(
              icon: icon(item, item.icon),
              selectedIcon: icon(item, current < 0 ? item.icon : item.selectedIcon),
              label: item.label,
            ),
        ],
      ),
    );
  }
}

class _OpenCommandPaletteIntent extends Intent {
  const _OpenCommandPaletteIntent();
}

class _OpenShortcutsIntent extends Intent {
  const _OpenShortcutsIntent();
}
