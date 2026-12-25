import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:oidea/core/network/api_client.dart';
import 'package:oidea/core/network/auth_session.dart';
import 'package:oidea/core/network/socket_service.dart';
import 'package:oidea/features/auth/providers/auth_provider.dart';
import 'package:oidea/features/whiteboard/canvas_bridge.dart';
import 'package:oidea/features/whiteboard/presentation/pages/whiteboard_excalidraw_page.dart';
import 'package:oidea/features/whiteboard/whiteboard_routes.dart';
import 'package:oidea/features/workspace/providers/workspace_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'sso_fakes.dart';

Map<String, dynamic> boardJson(
  String id, {
  String title = '白板',
  String updatedAt = '2026-12-25T02:00:00.000Z',
  int pageCount = 1,
  String? thumbnailUrl,
}) =>
    {
      'id': id,
      'workspaceId': 'ws-1',
      'title': title,
      'updatedAt': updatedAt,
      'pageCount': pageCount,
      'thumbnailUrl': thumbnailUrl,
    };

Map<String, dynamic> pageJson(String id, {String format = 'excalidraw'}) =>
    {'id': id, 'format': format, 'thumbnailUrl': null, 'updatedAt': '2026-12-25T02:00:00.000Z'};

/// 記憶體裡的白板後端。[calls] 只記會改資料的呼叫。
class FakeBoardApi extends Fake implements ApiClient {
  FakeBoardApi({List<Map<String, dynamic>>? boards, Map<String, List<Map<String, dynamic>>>? pages})
      : boards = boards ?? [],
        pages = pages ?? {};

  final List<Map<String, dynamic>> boards;
  final Map<String, List<Map<String, dynamic>>> pages;
  final calls = <String>[];
  int listed = 0;

  /// 會改資料的呼叫都失敗（例如斷網）。
  bool failing = false;

  void _record(String call) {
    calls.add(call);
    if (failing) throw DioException(requestOptions: RequestOptions(path: call));
  }

  static Never _status(int code, String path) {
    final request = RequestOptions(path: path);
    throw DioException(requestOptions: request, response: Response(requestOptions: request, statusCode: code));
  }

  @override
  String get baseUrlForBridge => 'https://api.test/api';

  @override
  Future<Map<String, dynamic>> getMe() async =>
      {'id': 'u-1', 'email': 'amy@corp.example', 'displayName': '王小美', 'avatarUrl': null};

  @override
  Future<List<dynamic>> getWorkspaces() async => [
        {'id': 'ws-1', 'name': '公司'},
      ];

  @override
  Future<List<dynamic>> getWhiteboards(String workspaceId) async {
    listed++;
    return [for (final board in boards) {...board}];
  }

  @override
  Future<Map<String, dynamic>> getWhiteboard(String id) async =>
      boards.where((board) => board['id'] == id).firstOrNull ?? _status(404, 'whiteboard/$id');

  @override
  Future<Map<String, dynamic>> createWhiteboard(Map<String, dynamic> body) async {
    _record('create:${body['workspaceId']}:${body['title']}');
    final board = boardJson('b-new', title: body['title'] as String);
    boards.insert(0, board);
    pages['b-new'] = [pageJson('p-new')];
    return board;
  }

  @override
  Future<void> renameWhiteboard(String id, String title) async {
    _record('rename:$id:$title');
    boards.firstWhere((board) => board['id'] == id)['title'] = title;
  }

  @override
  Future<void> deleteWhiteboard(String id) async {
    _record('delete:$id');
    boards.removeWhere((board) => board['id'] == id);
  }

  @override
  Future<List<dynamic>> getWhiteboardPages(String boardId) async =>
      pages[boardId] ?? _status(404, 'whiteboard/$boardId/pages');

  @override
  Future<Map<String, dynamic>> getWhiteboardPage(String boardId, String pageId) async =>
      {'id': pageId, 'format': 'pencilkit', 'drawing': null};

  @override
  Future<void> saveWhiteboardPage(
    String boardId,
    String pageId, {
    required String drawingBase64,
    String? thumbnailBase64,
  }) async =>
      _record('save:$boardId:$pageId:$drawingBase64');

  @override
  Future<Map<String, dynamic>> createWhiteboardPage(String boardId, {String? format}) async {
    _record('addPage:$boardId:$format');
    final page = pageJson('p-new', format: format!);
    pages[boardId]!.add(page);
    return page;
  }

  @override
  Future<void> reorderWhiteboardPages(String boardId, List<String> orderedIds) async {
    _record('reorder:$boardId:${orderedIds.join(',')}');
    pages[boardId]!.sort((a, b) => orderedIds.indexOf(a['id'] as String) - orderedIds.indexOf(b['id'] as String));
  }

  @override
  Future<void> deleteWhiteboardPage(String boardId, String pageId) async {
    _record('deletePage:$boardId:$pageId');
    pages[boardId]!.removeWhere((page) => page['id'] == pageId);
  }
}

/// 假的 iPad 手寫元件：建得起來，裡面的筆跡永遠是 [ink]。
void fakePencilCanvas(WidgetTester tester, {List<int> ink = const [1, 2, 3]}) {
  final messenger = tester.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(SystemChannels.platform_views, (call) async {
    if (call.method != 'create') return null;
    messenger.setMockMethodCallHandler(
      MethodChannel('oidea/pencil_canvas_${(call.arguments as Map)['id']}'),
      (call) async => call.method == 'getDrawing' ? Uint8List.fromList(ink) : null,
    );
    return null;
  });
}

/// 橋另一頭的假畫布：記下 App 送進來的訊息，收到 flush 就照 [saved] 回答。
class FakeCanvas {
  final received = <Map<String, dynamic>>[];

  /// 收到 flush 時回答有沒有存好；null 是不回答。
  bool? saved = true;

  /// 打開之後會不會載入好；false 是一直在載入，可以再用 [fail] 變成載入失敗。
  bool loads = true;

  CanvasBridge? _bridge;

  Iterable<String> get types => received.map((message) => message['type'] as String);
  Map<String, dynamic> last(String type) => received.lastWhere((message) => message['type'] == type);

  Future<void> say(Map<String, Object?> message) => _bridge!.receive(jsonEncode(message));

  void fail() => _bridge!.failed.value = true;

  void _attach(CanvasBridge bridge) {
    _bridge = bridge;
    bridge.send = (raw) {
      final message = jsonDecode(raw) as Map<String, dynamic>;
      received.add(message);
      if (message['type'] == 'flush' && saved != null) say({'type': 'flushed', 'saved': saved});
    };
    if (loads) say({'type': 'ready'});
  }
}

class _FakeFrame extends StatefulWidget {
  const _FakeFrame({required this.canvas, required this.bridge});

  final FakeCanvas canvas;
  final CanvasBridge bridge;

  @override
  State<_FakeFrame> createState() => _FakeFrameState();
}

class _FakeFrameState extends State<_FakeFrame> {
  @override
  void initState() {
    super.initState();
    widget.canvas._attach(widget.bridge);
  }

  @override
  Widget build(BuildContext context) => const Center(child: Text('畫布在這裡'));
}

/// 真的白板路由，外面跟 App 一樣包一層有側欄的外框（側欄只有「聊天」）。
class BoardApp {
  BoardApp({required this.api, FakeCanvas? canvas, String at = '/whiteboard', TokenStore? tokens, Dio? authDio})
      : canvas = canvas ?? FakeCanvas() {
    SharedPreferences.setMockInitialValues({});
    final routerProvider = Provider((ref) {
      return GoRouter(initialLocation: at, routes: [
        ShellRoute(
          builder: (context, state, child) => Column(children: [
            TextButton(onPressed: () => context.go('/chat'), child: const Text('聊天')),
            Expanded(child: child),
          ]),
          routes: [
            GoRoute(path: '/chat', builder: (_, __) => const Scaffold(body: Text('聊天的內容'))),
            whiteboardRoute(ref),
          ],
        ),
      ]);
    });
    container = ProviderContainer(overrides: [
      apiClientProvider.overrideWithValue(api),
      canvasFrameProvider.overrideWithValue((bridge) => _FakeFrame(canvas: this.canvas, bridge: bridge)),
      authSessionProvider.overrideWithValue(AuthSession(
        store: tokens ?? MemoryTokenStore(accessToken: 'token-1', refreshToken: 'refresh-1'),
        refreshDio: authDio ?? Dio(),
      )),
      socketProvider.overrideWithValue(FakeSocketService()),
    ]);
    addTearDown(container.dispose);
    router = container.read(routerProvider);
  }

  /// 跟真的 App 一樣先確認登入（帶出使用者與目前的工作空間），才顯示畫面。
  Future<void> _signIn(WidgetTester tester) async {
    container.read(authStateProvider);
    for (var i = 0; container.read(currentWorkspaceIdProvider) == null; i++) {
      if (i == 20) fail('登入檢查沒有完成');
      await tester.pump();
    }
  }

  final FakeBoardApi api;
  final FakeCanvas canvas;
  late final ProviderContainer container;
  late final GoRouter router;
  final themeMode = ValueNotifier(ThemeMode.light);

  String get location => router.routerDelegate.currentConfiguration.uri.toString();

  /// [settle] 為 false：畫面上有一直在轉的東西時用，只推進到畫面出來。
  Future<void> pump(WidgetTester tester, {bool settle = true}) async {
    await _signIn(tester);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: ValueListenableBuilder(
        valueListenable: themeMode,
        builder: (_, mode, __) => MaterialApp.router(
          routerConfig: router,
          theme: ThemeData(brightness: Brightness.light),
          darkTheme: ThemeData(brightness: Brightness.dark),
          themeMode: mode,
        ),
      ),
    ));
    settle ? await tester.pumpAndSettle() : await tester.pump(const Duration(seconds: 1));
  }
}
