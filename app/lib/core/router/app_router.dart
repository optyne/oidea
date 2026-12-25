import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../config/feature_flags.dart';
import '../../features/auth/presentation/pages/auth_callback_page.dart';
import '../../features/auth/presentation/pages/login_page.dart';
import '../../features/auth/providers/auth_provider.dart';
import '../../features/auth/sso/sso_service.dart' show ssoCallbackPath;
import '../../features/chat/presentation/pages/chat_page.dart';
import '../../features/notifications/presentation/pages/notifications_page.dart';
import '../../features/project/presentation/pages/project_home_page.dart';
import '../../features/project/presentation/pages/board_page.dart';
import '../../features/project/presentation/pages/task_detail_page.dart';
import '../../features/meeting/presentation/pages/meeting_home_page.dart';
import '../../features/meeting/presentation/pages/meeting_room_page.dart';
import '../../features/whiteboard/presentation/pages/whiteboard_home_page.dart';
import '../../features/whiteboard/presentation/pages/whiteboard_canvas_page.dart';
import '../../features/whiteboard/presentation/pages/whiteboard_pages_page.dart';
import '../../features/whiteboard/presentation/pages/whiteboard_pencil_page.dart';
import '../../features/whiteboard/presentation/pages/whiteboard_excalidraw_page.dart';
import '../../features/erp/presentation/pages/erp_home_page.dart';
import '../../features/erp/presentation/pages/attendance_page.dart';
import '../../features/erp/presentation/pages/expenses_page.dart';
import '../../features/erp/presentation/pages/leaves_page.dart';
import '../../features/erp/presentation/pages/members_page.dart';
import '../../features/admin/admin_access.dart';
import '../../features/admin/models/admin_models.dart';
import '../../features/admin/presentation/pages/admin_home_page.dart';
import '../../features/admin/presentation/pages/audit_page.dart';
import '../../features/admin/presentation/pages/departments_page.dart';
import '../../features/admin/presentation/pages/holidays_page.dart';
import '../../features/admin/presentation/pages/employees_page.dart';
import '../../features/admin/presentation/pages/my_profile_page.dart';
import '../../features/admin/presentation/pages/roles_page.dart';
import '../../features/admin/presentation/widgets/admin_widgets.dart';
import '../../features/admin/providers/admin_providers.dart';
import '../../features/notes/presentation/pages/notes_home_page.dart';
import '../../features/files/presentation/pages/files_gallery_page.dart';
import '../../features/reminders/presentation/pages/reminders_page.dart';
import '../../features/spreadsheets/presentation/pages/spreadsheets_home_page.dart';
import '../../features/spreadsheets/presentation/pages/spreadsheet_editor_page.dart';
import '../../features/workspace/presentation/pages/invite_landing_page.dart';
import '../../features/workspace/providers/workspace_provider.dart';
import '../../shared/pages/main_shell.dart';

/// Top-level redirect of the app router.
String? authRedirect(String loc, {required bool isAuthenticated}) {
  final isLoggingIn = loc == '/login' || loc == ssoCallbackPath;
  // /invite/:token 是公開入口，未登入也可以看邀請資訊（landing page 自己引導登入）
  final isPublicInvite = loc.startsWith('/invite/');

  if (!isAuthenticated && !isLoggingIn && !isPublicInvite) return '/login';
  if (isAuthenticated && isLoggingIn) return '/chat';
  return null;
}

/// 聊天頁。頻道、討論串、要跳過去的訊息都在網址上。
///
/// 兩條聊天路由用同一個 key，所以換頻道是同一頁換參數，左邊的列表不會重建。
Page<void> _chatPage(BuildContext context, GoRouterState state) => NoTransitionPage(
      key: const ValueKey('chat'),
      child: ChatPage(
        channelId: state.pathParameters['channelId'],
        threadId: state.uri.queryParameters['thread'],
        messageId: state.uri.queryParameters['messageId'],
      ),
    );

/// 整個 App 只有一個路由器。登入、登出時重新判斷要不要轉址，但不重建，
/// 不然改個名字、換張頭像都會被帶回首頁。
final routerProvider = Provider<GoRouter>((ref) {
  final signedIn = ValueNotifier(ref.read(authStateProvider).isAuthenticated);
  ref.listen(authStateProvider.select((s) => s.isAuthenticated), (_, now) => signedIn.value = now);

  final router = GoRouter(
    initialLocation: '/chat',
    refreshListenable: signedIn,
    // 沒有這一頁（包括關掉的開會），回到聊天。
    onException: (context, state, router) => router.go('/chat'),
    redirect: (context, state) {
      final loc = state.matchedLocation;
      final base = authRedirect(loc, isAuthenticated: signedIn.value);
      if (base != null) return base;
      // /admin/*：權限已載入且不足就導走；還沒載入先放行，由頁面上的 AdminGuard 等載入完再判斷。
      if (loc == '/admin' || loc.startsWith('/admin/')) {
        final me = ref.read(companyMeProvider).valueOrNull;
        return adminRedirect(loc, me?.permissions.toSet());
      }
      return null;
    },
    routes: [
      GoRoute(path: '/login', builder: (context, state) => const LoginPage()),
      // SSO 回跳（Web）：未登入也要能進來，才能用 ticket 換 token
      GoRoute(path: ssoCallbackPath, builder: (context, state) => const AuthCallbackPage()),
      GoRoute(
        path: '/invite/:token',
        builder: (context, state) => InviteLandingPage(
          token: state.pathParameters['token']!,
        ),
      ),
      ShellRoute(
        builder: (context, state, child) => MainShell(location: state.uri.path, child: child),
        routes: [
          GoRoute(path: '/chat', pageBuilder: _chatPage),
          GoRoute(path: '/chat/channel/:channelId', pageBuilder: _chatPage),
          GoRoute(
            path: '/notifications',
            builder: (context, state) => const NotificationsPage(),
          ),
          GoRoute(
            path: '/projects',
            builder: (context, state) => const ProjectHomePage(),
            routes: [
              GoRoute(
                path: 'board/:projectId',
                builder: (context, state) => BoardPage(
                  projectId: state.pathParameters['projectId']!,
                ),
                routes: [
                  GoRoute(
                    path: 'task/:taskId',
                    builder: (context, state) => TaskDetailPage(
                      taskId: state.pathParameters['taskId']!,
                    ),
                  ),
                ],
              ),
            ],
          ),
          if (ref.watch(meetingsEnabledProvider))
            GoRoute(
              path: '/meetings',
              builder: (context, state) => const MeetingHomePage(),
              routes: [
                GoRoute(
                  path: 'room/:meetingId',
                  builder: (context, state) => MeetingRoomPage(
                    meetingId: state.pathParameters['meetingId']!,
                  ),
                ),
              ],
            ),
          GoRoute(
            path: '/whiteboard',
            builder: (context, state) => const WhiteboardHomePage(),
            routes: [
              GoRoute(
                path: 'canvas/:boardId',
                builder: (context, state) => WhiteboardCanvasPage(
                  boardId: state.pathParameters['boardId']!,
                ),
              ),
              GoRoute(
                path: 'pages/:boardId',
                builder: (context, state) => WhiteboardPagesPage(
                  boardId: state.pathParameters['boardId']!,
                ),
              ),
              GoRoute(
                path: 'pencil/:boardId/:pageId',
                builder: (context, state) => WhiteboardPencilPage(
                  boardId: state.pathParameters['boardId']!,
                  pageId: state.pathParameters['pageId']!,
                ),
              ),
              GoRoute(
                path: 'excalidraw/:boardId/:pageId',
                builder: (context, state) => WhiteboardExcalidrawPage(
                  boardId: state.pathParameters['boardId']!,
                  pageId: state.pathParameters['pageId']!,
                ),
              ),
            ],
          ),
          GoRoute(
            path: '/notes',
            builder: (context, state) => const NotesHomePage(),
          ),
          GoRoute(
            path: '/files',
            builder: (context, state) => const FilesGalleryPage(),
          ),
          GoRoute(
            path: '/reminders',
            builder: (context, state) => const RemindersPage(),
          ),
          GoRoute(
            path: '/sheets',
            builder: (context, state) => const SpreadsheetsHomePage(),
            routes: [
              GoRoute(
                path: ':sheetId',
                builder: (context, state) => SpreadsheetEditorPage(
                  sheetId: state.pathParameters['sheetId']!,
                ),
              ),
            ],
          ),
          GoRoute(
            path: '/erp',
            builder: (context, state) => const ErpHomePage(),
            routes: [
              GoRoute(
                path: 'attendance',
                builder: (context, state) => const AttendancePage(),
              ),
              GoRoute(
                path: 'expenses',
                builder: (context, state) => const ExpensesPage(),
              ),
              GoRoute(
                path: 'leaves',
                builder: (context, state) => const LeavesPage(),
              ),
              // 成員與權限：員工自建的工作空間照舊在這裡邀請與管理；
              // 公司工作空間的成員只由員工生命週期決定，角色改在後台 → 導到 /admin/roles。
              GoRoute(
                path: 'members',
                redirect: (context, state) => membersRedirect(
                  ref.read(currentWorkspaceIdProvider),
                  me: ref.read(companyMeProvider).valueOrNull,
                  workspaces: ref.read(workspacesProvider).valueOrNull,
                ),
                builder: (context, state) => const MembersPage(),
              ),
            ],
          ),
          GoRoute(
            path: '/profile',
            builder: (context, state) => const MyProfilePage(),
          ),
          GoRoute(
            path: '/admin',
            builder: (context, state) => const AdminGuard(child: AdminHomePage()),
            routes: [
              GoRoute(
                path: 'employees',
                builder: (context, state) => const AdminGuard(
                  anyOf: [AdminPerm.employeeReadAll],
                  child: EmployeesPage(),
                ),
              ),
              GoRoute(
                path: 'departments',
                builder: (context, state) => const AdminGuard(
                  anyOf: [AdminPerm.employeeReadAll],
                  child: DepartmentsPage(),
                ),
              ),
              GoRoute(
                path: 'holidays',
                builder: (context, state) => const AdminGuard(
                  anyOf: [AdminPerm.leavePolicyManage],
                  child: HolidaysPage(),
                ),
              ),
              GoRoute(
                path: 'roles',
                builder: (context, state) => const AdminGuard(
                  anyOf: [AdminPerm.memberRoleManage],
                  child: RolesPage(),
                ),
              ),
              GoRoute(
                path: 'audit',
                builder: (context, state) => const AdminGuard(
                  anyOf: [AdminPerm.auditRead],
                  child: AuditPage(),
                ),
              ),
            ],
          ),
        ],
      ),
    ],
  );
  ref.onDispose(() {
    router.dispose();
    signedIn.dispose();
  });
  return router;
});
