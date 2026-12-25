import 'dart:async';
import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/auth_session.dart';
import '../../../core/network/socket_service.dart';
import '../../workspace/workspace_storage.dart';
import '../../workspace/providers/workspace_provider.dart';
import '../sso/sso_callback.dart';
import '../sso/sso_service.dart';

class AuthState {
  /// 還在用上次留下的憑證還原登入。這時還不知道有沒有登入，畫面先顯示載入中，
  /// 不要閃過登入頁，也不要丟掉原本的網址。
  final bool isRestoring;
  final bool isLoading;
  final bool isAuthenticated;
  final String? userId;
  final String? email;
  final String? displayName;
  final String? avatarUrl;
  final String? error;

  const AuthState({
    this.isRestoring = false,
    this.isLoading = false,
    this.isAuthenticated = false,
    this.userId,
    this.email,
    this.displayName,
    this.avatarUrl,
    this.error,
  });

  AuthState copyWith({
    bool? isRestoring,
    bool? isLoading,
    bool? isAuthenticated,
    String? userId,
    String? email,
    String? displayName,
    String? avatarUrl,
    String? error,
  }) {
    return AuthState(
      isRestoring: isRestoring ?? this.isRestoring,
      isLoading: isLoading ?? this.isLoading,
      isAuthenticated: isAuthenticated ?? this.isAuthenticated,
      userId: userId ?? this.userId,
      email: email ?? this.email,
      displayName: displayName ?? this.displayName,
      avatarUrl: avatarUrl ?? this.avatarUrl,
      error: error,
    );
  }
}

final authStateProvider = StateNotifierProvider<AuthNotifier, AuthState>((ref) {
  return AuthNotifier(
    ref,
    ref.watch(apiClientProvider),
    ref.watch(socketProvider),
    ref.watch(authSessionProvider),
  );
});

const badCredentialsMessage = '帳號或密碼錯誤';

const _sessionExpiredMessage = '登入已過期，請重新登入';

String _formatAuthError(Object e) {
  const failed = '登入失敗，請稍後再試';
  return switch (e is DioException ? e.response?.statusCode : null) {
    401 => badCredentialsMessage,
    404 => failed,
    _ => apiErrorMessage(e, fallback: failed),
  };
}

class AuthNotifier extends StateNotifier<AuthState> {
  final Ref _ref;
  final ApiClient _api;
  final SocketService _socket;
  final AuthSession _session;
  StreamSubscription<void>? _expiredSub;
  static const _storage = FlutterSecureStorage();

  AuthNotifier(this._ref, this._api, this._socket, this._session) : super(const AuthState(isRestoring: true)) {
    _expiredSub = _session.onSessionExpired.listen((_) => _onSessionExpired());
    unawaited(_restore());
  }

  @override
  void dispose() {
    _expiredSub?.cancel();
    super.dispose();
  }

  /// Refresh token was rejected: tokens are already cleared by [AuthSession];
  /// drop local state so the router redirects to /login (once).
  Future<void> _onSessionExpired() async {
    if (!state.isAuthenticated) return;
    _socket.disconnect();
    state = const AuthState(error: _sessionExpiredMessage);
    _ref.read(currentWorkspaceIdProvider.notifier).state = null;
    await WorkspaceStorage.write(null);
    _ref.invalidate(workspacesProvider);
  }

  Future<void> _bootstrapWorkspace() async {
    _ref.invalidate(workspacesProvider);
    try {
      final list = await _ref.read(workspacesProvider.future);
      final ids = <String>[];
      for (final e in list) {
        if (e is Map && e['id'] is String) {
          ids.add(e['id'] as String);
        }
      }
      if (ids.isEmpty) {
        _ref.read(currentWorkspaceIdProvider.notifier).state = null;
        await WorkspaceStorage.write(null);
        return;
      }
      final saved = await WorkspaceStorage.read();
      final pick = (saved != null && ids.contains(saved)) ? saved : ids.first;
      _ref.read(currentWorkspaceIdProvider.notifier).state = pick;
      await WorkspaceStorage.write(pick);
    } catch (_) {
      _ref.read(currentWorkspaceIdProvider.notifier).state = null;
      await WorkspaceStorage.write(null);
    }
  }

  /// 使用者按「重新整理」：再抓一次自己有哪些工作空間。
  Future<void> reloadWorkspaces() => _bootstrapWorkspace();

  /// 用上次留下的憑證還原登入。
  Future<void> _restore() async {
    try {
      if (await _session.store.readAccessToken() == null) return;
      final user = await _getMeWhenReachable();
      if (user == null) return;
      state = state.copyWith(
        isRestoring: false,
        isAuthenticated: true,
        userId: user['id'],
        email: user['email'],
        displayName: user['displayName'],
        avatarUrl: user['avatarUrl'],
      );
      _socket.connect();
      await _bootstrapWorkspace();
    } catch (_) {
      // 讀不到憑證，當作沒有登入。
    } finally {
      if (mounted && state.isRestoring) state = state.copyWith(isRestoring: false, error: state.error);
    }
  }

  /// 後端說憑證無效才算登出，回 null。連不上或後端正在更新時，憑證還是好的，等一下再試，
  /// 不然每次更新時重新整理頁面的人都會被登出。
  Future<Map<String, dynamic>?> _getMeWhenReachable() async {
    for (var wait = 2; mounted; wait = math.min(wait * 2, 15)) {
      try {
        return await _api.getMe();
      } catch (e) {
        final status = e is DioException ? e.response?.statusCode : 401;
        if (!mounted) return null;
        if (const [400, 401, 403, 404].contains(status)) {
          state = state.copyWith(error: _sessionExpiredMessage);
          await _session.store.clear();
          return null;
        }
        state = state.copyWith(error: '連不上伺服器，重新連線中…');
        await Future<void>.delayed(Duration(seconds: wait));
      }
    }
    return null;
  }

  /// [breakGlass]: emergency owner login. The backend answers 404 for anyone
  /// not allowed (not listed, not an owner, wrong password), so 404 means
  /// 「帳號或密碼錯誤」 here instead of the developer "API not found" hint.
  Future<void> login(String email, String password, {bool breakGlass = false}) async {
    state = state.copyWith(isLoading: true, error: null);
    try {
      final response = await _api.login(email, password);
      await _completeLogin(response);
    } catch (e) {
      final notFound = e is DioException && e.response?.statusCode == 404;
      state = state.copyWith(
        isLoading: false,
        error: breakGlass && notFound ? badCredentialsMessage : _formatAuthError(e),
      );
    }
  }

  /// Starts company SSO. Web: the tab navigates to the backend and this never
  /// completes in practice (state stays loading). Mobile: runs the system auth
  /// session, then exchanges the ticket.
  Future<void> loginWithSso() async {
    state = state.copyWith(isLoading: true, error: null);
    try {
      final result = await _ref.read(ssoServiceProvider).start();
      if (result == null) return;
      await completeSso(result.callback, verifier: result.verifier);
    } on PlatformException catch (e) {
      // User closed the auth sheet: not an error worth a banner.
      final canceled = e.code == 'CANCELED' || e.code == 'CANCELLED';
      state = AuthState(error: canceled ? null : ssoGenericFailure);
    } catch (_) {
      state = const AuthState(error: ssoGenericFailure);
    }
  }

  /// Web `/auth/callback`: takes (and removes) the verifier saved before the
  /// redirect, then exchanges. Returns true when the user is logged in.
  Future<bool> completeWebSso(SsoCallback callback) {
    final verifier = _ref.read(ssoServiceProvider).takeWebVerifier();
    return completeSso(callback, verifier: verifier);
  }

  /// Exchanges an SSO ticket for tokens. Returns true when logged in;
  /// otherwise [AuthState.error] holds the message for the login page.
  Future<bool> completeSso(SsoCallback callback, {required String? verifier}) async {
    switch (callback) {
      case SsoError(:final code):
        state = AuthState(error: ssoErrorMessage(code));
        return false;
      case SsoMissing():
        state = const AuthState(error: ssoGenericFailure);
        return false;
      case SsoTicket(:final ticket):
        if (verifier == null || verifier.isEmpty) {
          // Verifier lost (other tab, storage cleared, app restarted).
          state = const AuthState(error: ssoTimeoutMessage);
          return false;
        }
        state = state.copyWith(isLoading: true, error: null);
        try {
          final response = await _api.exchangeOidcTicket(ticket: ticket, appVerifier: verifier);
          await _completeLogin(response);
          return true;
        } catch (e) {
          await _session.store.clear();
          state = AuthState(error: _formatSsoExchangeError(e));
          return false;
        }
    }
  }

  Future<void> _completeLogin(Map<String, dynamic> response) async {
    await _saveTokens(response);
    final userData = response['user'];
    state = state.copyWith(
      isLoading: false,
      isAuthenticated: true,
      userId: userData is Map ? userData['id'] as String? : null,
      email: userData is Map ? userData['email'] as String? : null,
    );
    _socket.connect();
    await _loadProfile();
    await _bootstrapWorkspace();
  }

  Future<void> _saveTokens(Map<String, dynamic> response) {
    return _session.store.save(
      accessToken: response['accessToken'] as String,
      refreshToken: response['refreshToken'] as String?,
    );
  }

  Future<void> _loadProfile() async {
    try {
      final user = await _api.getMe();
      state = state.copyWith(
        displayName: user['displayName'],
        avatarUrl: user['avatarUrl'],
      );
    } catch (_) {}
  }

  /// Called after external profile update to refresh state.
  Future<void> reloadProfile() => _loadProfile();

  Future<void> logout() async {
    _socket.disconnect();
    // Revokes the refresh token server-side (best effort) and clears it locally.
    await _session.logout();
    await _storage.deleteAll();
    _ref.read(currentWorkspaceIdProvider.notifier).state = null;
    await WorkspaceStorage.write(null);
    _ref.invalidate(workspacesProvider);
    state = const AuthState();
    await _endIdpSession();
  }

  /// Web: also end the IdP session, otherwise the next "使用公司帳號登入"
  /// signs the same person in again without asking.
  Future<void> _endIdpSession() async {
    try {
      final config = await _ref.read(authConfigProvider.future).timeout(const Duration(seconds: 3));
      _ref.read(ssoServiceProvider).endBrowserSession(config.endSessionUrl);
    } catch (_) {
      // Config unavailable: local logout already done.
    }
  }
}

/// Message for a failed `auth/oidc/exchange`. Uses a known error code from
/// the response body when there is one; never includes the request body.
String _formatSsoExchangeError(Object e) {
  if (e is DioException) {
    final data = e.response?.data;
    if (data is Map) {
      for (final key in const ['code', 'error', 'message']) {
        final v = data[key];
        if (v is String && isKnownSsoErrorCode(v)) return ssoErrorMessage(v);
      }
    }
    final status = e.response?.statusCode;
    if (status == 400 || status == 401) return ssoTimeoutMessage;
  }
  return ssoGenericFailure;
}
