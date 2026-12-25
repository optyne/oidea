/// 時間的寫法，一律用使用者電腦的時區。
library;

String _two(int n) => n.toString().padLeft(2, '0');

/// `15:20`
String formatTime(DateTime time) {
  final t = time.toLocal();
  return '${_two(t.hour)}:${_two(t.minute)}';
}

bool isSameDay(DateTime a, DateTime b) {
  final x = a.toLocal();
  final y = b.toLocal();
  return x.year == y.year && x.month == y.month && x.day == y.day;
}

/// `今天`、`昨天`、`12月24日（四）`；不是今年的加上年份。
String formatDay(DateTime time, {DateTime? now}) {
  final t = time.toLocal();
  final today = (now ?? DateTime.now()).toLocal();
  if (isSameDay(t, today)) return '今天';
  if (isSameDay(t, DateTime(today.year, today.month, today.day - 1))) return '昨天';
  final day = '${t.month}月${t.day}日（${'一二三四五六日'[t.weekday - 1]}）';
  return t.year == today.year ? day : '${t.year}年$day';
}

String formatDayAndTime(DateTime time) => '${formatDay(time)} ${formatTime(time)}';
