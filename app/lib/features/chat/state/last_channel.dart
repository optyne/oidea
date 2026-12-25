import 'package:shared_preferences/shared_preferences.dart';

/// 記住每個工作空間上次看的頻道，下次進聊天直接打開。
abstract final class LastChannel {
  static String _key(String workspaceId) => 'chat.lastChannel.$workspaceId';

  static Future<String?> read(String workspaceId) async =>
      (await SharedPreferences.getInstance()).getString(_key(workspaceId));

  static Future<void> write(String workspaceId, String channelId) async =>
      (await SharedPreferences.getInstance()).setString(_key(workspaceId), channelId);
}
