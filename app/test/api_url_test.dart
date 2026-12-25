import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/api_url.dart';

void main() {
  const base = 'https://api.example.test/api/';

  test('相對網址補上 API 主機，查詢參數原樣保留', () {
    expect(
      resolveApiUrl('/files/f1/content?exp=1&sig=a-b_c', baseUrl: base),
      'https://api.example.test/api/files/f1/content?exp=1&sig=a-b_c',
    );
    expect(resolveApiUrl('files/f1', baseUrl: base), 'https://api.example.test/api/files/f1');
  });

  test('完整網址不動；空值回 null', () {
    expect(resolveApiUrl('https://cdn.example.test/a.png', baseUrl: base), 'https://cdn.example.test/a.png');
    expect(resolveApiUrl(null, baseUrl: base), isNull);
    expect(resolveApiUrl('', baseUrl: base), isNull);
  });
}
