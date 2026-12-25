import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart' show CancelToken;
import 'package:flutter/foundation.dart' show immutable;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/network/api_error.dart';
import '../../files/file_links.dart';
import '../../mentions/mention_text_controller.dart';
import '../data/chat_api.dart';
import '../models/chat_models.dart';
import '../platform/page_host.dart';
import 'chat_scope.dart';
import 'conversation.dart';

/// 每一串對話各自的草稿：打到一半的字與附件。切到別的頻道再回來都還在。
final composerProvider =
    StateNotifierProvider.family<ComposerController, ComposerState, ConversationKey>((ref, key) {
  final scope = ref.watch(chatScopeProvider);
  final client = ref.watch(apiClientProvider);
  // 先問好後端的上傳上限，選檔案的時候就有。
  ref.listen(maxUploadBytesProvider, (_, __) {});
  return ComposerController(
    uploadLimit: () => ref.read(maxUploadBytesProvider),
    upload: (name, bytes, onProgress, cancelToken) => ref.read(chatApiProvider).upload(
          workspaceId: scope?.workspaceId ?? '',
          channelId: key.channelId,
          fileName: name,
          bytes: bytes,
          onProgress: onProgress,
          cancelToken: cancelToken,
        ),
    deleteUploaded: client.deleteFile,
  );
});

typedef UploadFile = Future<ChatFile> Function(
  String name,
  Uint8List bytes,
  void Function(int sent, int total) onProgress,
  CancelToken cancelToken,
);

enum AttachmentStatus { waiting, uploading, done, failed }

@immutable
class Attachment {
  const Attachment({
    required this.id,
    required this.name,
    required this.mimeType,
    required this.bytes,
    this.status = AttachmentStatus.waiting,
    this.progress = 0,
    this.error,
    this.file,
  });

  final int id;
  final String name;
  final String mimeType;

  /// 重試與縮圖要用；讀不到的檔案是 null。
  final Uint8List? bytes;
  final AttachmentStatus status;

  /// 0～1。
  final double progress;

  /// 失敗的原因（給人看的文字）。
  final String? error;

  /// 上傳好的檔案。
  final ChatFile? file;

  bool get canRetry => status == AttachmentStatus.failed && bytes != null;
  bool get isBusy => status == AttachmentStatus.waiting || status == AttachmentStatus.uploading;

  Attachment copyWith({
    required AttachmentStatus status,
    double progress = 0,
    String? error,
    ChatFile? file,
  }) =>
      Attachment(
        id: id,
        name: name,
        mimeType: mimeType,
        bytes: bytes,
        status: status,
        progress: progress,
        error: error,
        file: file,
      );
}

@immutable
class ComposerState {
  const ComposerState({this.attachments = const [], this.notice});

  final List<Attachment> attachments;

  /// 現在不能送出、或有檔案沒加入的原因。
  final String? notice;
}

class ComposerController extends StateNotifier<ComposerState> {
  ComposerController({
    required UploadFile upload,
    required Future<void> Function(String fileId) deleteUploaded,
    int Function()? uploadLimit,
  })  : _upload = upload,
        _uploadLimit = uploadLimit ?? (() => maxUploadBytes),
        _deleteUploaded = deleteUploaded,
        super(const ComposerState()) {
    text.addListener(_onTextChanged);
  }

  /// 後端一則訊息的上限。
  static const maxFiles = 10;
  static const maxLength = 10000;
  static const _parallelUploads = 3;

  final UploadFile _upload;
  final Future<void> Function(String fileId) _deleteUploaded;

  /// 現在單一檔案的上限（後端說的，沒說就是預設值）。
  final int Function() _uploadLimit;
  final MentionTextController text = MentionTextController();

  int _nextId = 0;
  int _uploading = 0;
  final Map<int, CancelToken> _tokens = {};
  String _lastText = '';

  /// 有沒有東西可以送（還在上傳時按送出會說明原因，所以也算有）。
  bool get hasContent => text.text.trim().isNotEmpty || state.attachments.isNotEmpty;

  void _onTextChanged() {
    if (text.text == _lastText) return;
    _lastText = text.text;
    if (state.notice != null) _say(null);
  }

  void _say(String? notice) => state = ComposerState(attachments: state.attachments, notice: notice);

  // ── 附件 ──

  void addFiles(List<PickedFile> files) {
    if (files.isEmpty || !mounted) return;
    final room = maxFiles - state.attachments.length;
    state = ComposerState(
      attachments: [
        ...state.attachments,
        for (final f in files.take(room)) _attachment(f),
      ],
      notice: files.length > room ? '一則訊息最多 $maxFiles 個附件，多的沒有加入' : null,
    );
    _startUploads();
  }

  Attachment _attachment(PickedFile f) {
    final tooLarge = f.bytes == null ? null : uploadTooLargeMessage(f.bytes!.length, limit: _uploadLimit());
    if (tooLarge != null) {
      // 不留內容：傳了也會被後端拒絕，重試沒有用。
      return Attachment(id: _nextId++, name: f.name, mimeType: f.mimeType, bytes: null, status: AttachmentStatus.failed, error: tooLarge);
    }
    final waiting = Attachment(id: _nextId++, name: f.name, mimeType: f.mimeType, bytes: f.bytes);
    if (f.bytes != null) return waiting;
    return waiting.copyWith(status: AttachmentStatus.failed, error: '讀不到這個檔案，可能是資料夾或檔案太大');
  }

  void retry(int id) {
    _patch(id, (a) => a.canRetry ? a.copyWith(status: AttachmentStatus.waiting) : a);
    _say(null);
    _startUploads();
  }

  void remove(int id) {
    final attachment = state.attachments.where((a) => a.id == id).firstOrNull;
    if (attachment == null) return;
    state = ComposerState(attachments: [for (final a in state.attachments) if (a.id != id) a]);
    _tokens[id]?.cancel();
    // 已經傳上去、但沒有要送出的檔案，不留在檔案庫裡。
    final uploaded = attachment.file;
    if (uploaded != null) unawaited(_discardUploaded(uploaded));
  }

  Future<void> _discardUploaded(ChatFile file) async {
    try {
      await _deleteUploaded(file.id);
    } catch (_) {
      // 留著也不影響使用，到檔案庫可以再刪。
    }
  }

  void _startUploads() {
    for (final a in state.attachments) {
      if (_uploading >= _parallelUploads) return;
      if (a.status == AttachmentStatus.waiting) unawaited(_start(a));
    }
  }

  Future<void> _start(Attachment attachment) async {
    final id = attachment.id;
    final token = _tokens[id] = CancelToken();
    _uploading++;
    _patch(id, (a) => a.copyWith(status: AttachmentStatus.uploading));
    var shown = 0;
    try {
      final file = await _upload(attachment.name, attachment.bytes!, (sent, total) {
        final percent = total > 0 ? sent * 100 ~/ total : 0;
        if (percent == shown) return;
        shown = percent;
        _patch(
          id,
          (a) => a.status == AttachmentStatus.uploading
              ? a.copyWith(status: AttachmentStatus.uploading, progress: percent / 100)
              : a,
        );
      }, token);
      if (!mounted || !state.attachments.any((a) => a.id == id)) {
        unawaited(_discardUploaded(file)); // 上傳完成的同時被移除了
      } else {
        _patch(id, (a) => a.copyWith(status: AttachmentStatus.done, progress: 1, file: file));
      }
    } catch (e) {
      final reason = apiErrorMessage(e, fallback: '上傳失敗');
      _patch(id, (a) => a.copyWith(status: AttachmentStatus.failed, error: reason));
    } finally {
      _tokens.remove(id);
      _uploading--;
      if (mounted) _startUploads();
    }
  }

  void _patch(int id, Attachment Function(Attachment a) change) {
    if (!mounted) return;
    state = ComposerState(
      attachments: [for (final a in state.attachments) a.id == id ? change(a) : a],
      notice: state.notice,
    );
  }

  // ── 送出 ──

  /// 可以送就交給 [send] 並清空；不能送就說明原因。回傳有沒有送出。
  bool submit(void Function(String content, List<ChatFile> files) send) {
    final content = text.markup.trim();
    final files = state.attachments;
    if (content.isEmpty && files.isEmpty) return false;
    final problem = files.any((a) => a.isBusy)
        ? '附件還在上傳，傳完才能送出'
        : files.any((a) => a.status == AttachmentStatus.failed)
            ? '有附件沒有上傳成功，請重試或移除'
            : content.length > maxLength
                ? '訊息太長了（上限 $maxLength 字），請分成幾則'
                : null;
    if (problem != null) {
      _say(problem);
      return false;
    }
    state = const ComposerState();
    text.clear();
    send(content, [for (final a in files) a.file!]);
    return true;
  }

  @override
  void dispose() {
    for (final token in _tokens.values.toList()) {
      token.cancel();
    }
    text.dispose();
    super.dispose();
  }
}
