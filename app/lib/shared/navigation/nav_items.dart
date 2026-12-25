import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/config/feature_flags.dart';
import '../../features/admin/providers/admin_providers.dart';

/// 主導覽的一項。側欄與手機底部導覽共用同一份清單，並以網址判斷目前在哪一項，
/// 所以少一項（例如關掉開會）也不會錯位。
@immutable
class NavItem {
  const NavItem(this.label, this.route, this.icon, this.selectedIcon);

  final String label;
  final String route;
  final IconData icon;
  final IconData selectedIcon;

  bool matches(String path) => path == route || path.startsWith('$route/');
}

const chatNavItem = NavItem('通訊', '/chat', Icons.chat_bubble_outline, Icons.chat_bubble);

final navItemsProvider = Provider<List<NavItem>>((ref) => [
      chatNavItem,
      const NavItem('專案', '/projects', Icons.dashboard_outlined, Icons.dashboard),
      if (ref.watch(meetingsEnabledProvider))
        const NavItem('會議', '/meetings', Icons.videocam_outlined, Icons.videocam),
      const NavItem('白板', '/whiteboard', Icons.draw_outlined, Icons.draw),
      const NavItem('筆記', '/notes', Icons.article_outlined, Icons.article),
      const NavItem('檔案', '/files', Icons.folder_outlined, Icons.folder),
      const NavItem('試算表', '/sheets', Icons.grid_on_outlined, Icons.grid_on),
      const NavItem('ERP', '/erp', Icons.business_center_outlined, Icons.business_center),
      // 只對有任一後台權限的人顯示。
      if (ref.watch(hasAdminAccessProvider))
        const NavItem('後台', '/admin', Icons.admin_panel_settings_outlined, Icons.admin_panel_settings),
    ]);
