import 'package:flutter_riverpod/flutter_riverpod.dart';

/// 開會功能（預設關閉）。打包時加 `--dart-define=FEATURE_MEETINGS=true` 才會出現；
/// 關著的時候側欄、手機導覽、路由、登入頁都看不到。
final meetingsEnabledProvider = Provider<bool>((ref) => const bool.fromEnvironment('FEATURE_MEETINGS'));
