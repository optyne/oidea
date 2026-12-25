import 'package:flutter/material.dart';

import '../../../../core/theme/app_theme.dart';
import '../chat_ui.dart';

/// 訊息上滑過就能直接按的幾個。
const quickEmojis = ['👍', '❤️', '😂'];

/// 名稱給滑鼠提示與讀屏用。
const _emojis = {
  '👍': '讚',
  '❤️': '愛心',
  '😂': '笑到流淚',
  '😮': '驚訝',
  '🎉': '慶祝',
  '🙏': '拜託、感謝',
  '👏': '拍手',
  '💪': '加油',
  '👌': '沒問題',
  '✅': '完成',
  '❌': '不行',
  '⭕': '可以',
  '👀': '我在看',
  '🙋': '我來',
  '🙇': '不好意思',
  '🤝': '合作',
  '😀': '開心',
  '😄': '大笑',
  '😊': '微笑',
  '😍': '好喜歡',
  '😎': '帥氣',
  '🤔': '想一下',
  '😅': '冒冷汗',
  '🤣': '笑翻',
  '😉': '眨眼',
  '😴': '想睡',
  '😢': '難過',
  '😭': '大哭',
  '😡': '生氣',
  '😱': '嚇到',
  '🥳': '派對',
  '🥺': '拜託啦',
  '🫡': '收到',
  '🤯': '腦袋爆炸',
  '👎': '倒讚',
  '👋': '嗨、掰掰',
  '🔥': '熱門',
  '💯': '滿分',
  '⭐': '星星',
  '💡': '點子',
  '❓': '問號',
  '❗': '驚嘆號',
  '⚠️': '注意',
  '📌': '圖釘',
  '📅': '行事曆',
  '⏰': '鬧鐘',
  '🚀': '出發',
  '🍻': '乾杯',
  '☕': '咖啡',
  '🍱': '便當',
  '🎂': '蛋糕',
  '🌧️': '下雨',
};

/// 從按鈕旁邊浮出表情清單，回傳選到的那個。[context] 要是那顆按鈕的。
Future<String?> showEmojiPicker(BuildContext context) => showPopover<String>(
      context,
      size: const Size(336, 292),
      builder: (context) => GridView.count(
        padding: const EdgeInsets.all(OideaSpace.space2),
        crossAxisCount: 8,
        children: [
          for (final MapEntry(key: emoji, value: name) in _emojis.entries)
            Tooltip(
              message: name,
              excludeFromSemantics: true,
              child: Semantics(
                button: true,
                label: '$name $emoji',
                excludeSemantics: true,
                onTap: () => Navigator.pop(context, emoji),
                child: InkWell(
                  borderRadius: OideaRadius.mdAll,
                  onTap: () => Navigator.pop(context, emoji),
                  child: Center(child: Text(emoji, style: const TextStyle(fontSize: OideaFontSize.size22))),
                ),
              ),
            ),
        ],
      ),
    );

/// 「加表情」按鈕：自己帶著錨點，選了就回呼。
class EmojiButton extends StatelessWidget {
  const EmojiButton({
    super.key,
    required this.label,
    required this.onPicked,
    this.icon = Icons.add_reaction_outlined,
    this.size = 32,
    this.onOpenChanged,
  });

  final String label;
  final ValueChanged<String> onPicked;
  final IconData icon;
  final double size;
  final ValueChanged<bool>? onOpenChanged;

  @override
  Widget build(BuildContext context) => ChatIconButton(
        icon: icon,
        label: label,
        size: size,
        onPressed: () async {
          onOpenChanged?.call(true);
          final emoji = await showEmojiPicker(context);
          onOpenChanged?.call(false);
          if (emoji != null) onPicked(emoji);
        },
      );
}
