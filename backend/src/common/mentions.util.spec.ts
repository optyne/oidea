import { extractMentionTokens, stripMentionTokensForPreview, toPreview } from './mentions.util';

describe('extractMentionTokens', () => {
  it('兩種寫法都認得，重複的只算一次', () => {
    expect(extractMentionTokens('@[王小明](u-1) 請看，@amy_lin 也看一下 @[小明](u-1) @amy_lin')).toEqual({
      structuredIds: ['u-1'],
      usernames: ['amy_lin'],
      everyone: false,
    });
  });

  it('@[所有人](all) 是「所有人」，不會被當成使用者 id', () => {
    expect(extractMentionTokens('@[所有人](all) 下午開會，@[Bob](u-2) 主持')).toEqual({
      structuredIds: ['u-2'],
      usernames: [],
      everyone: true,
    });
  });

  it('自己打的 @all 或「所有人」三個字不算，只有選單插入的寫法才算', () => {
    expect(extractMentionTokens('@所有人 @[所有人] (all) 所有人').everyone).toBe(false);
    expect(extractMentionTokens('@all').everyone).toBe(false);
  });

  it('顯示名稱含方括號也認得，不會吃到前一個方括號', () => {
    expect(extractMentionTokens('@[Amy [PM]](u-3)').structuredIds).toEqual(['u-3']);
    expect(extractMentionTokens('@[待辦] 給 @[Bob](u-2)').structuredIds).toEqual(['u-2']);
  });

  it('email 與網址裡的 @ 不是提及', () => {
    for (const text of ['寄到 bob@company.com', 'a.b@company.com', 'x+tag@company.io', 'https://host/@company', 'a-@company']) {
      expect([text, extractMentionTokens(text).usernames]).toEqual([text, []]);
    }
  });

  it('帳號裡的 . 與 - 算在帳號裡，句尾的標點不算；括號或中文後面可以直接提及', () => {
    expect(extractMentionTokens('@john.doe 你好').usernames).toEqual(['john.doe']);
    expect(extractMentionTokens('請問@mary-ann，還有（@amy_lin）跟 @bob.').usernames).toEqual(['mary-ann', 'amy_lin', 'bob']);
    expect(extractMentionTokens('@a. @- @.x').usernames).toEqual([]);
  });

  it('沒有內容回空的結果', () => {
    expect(extractMentionTokens('')).toEqual({ structuredIds: [], usernames: [], everyone: false });
  });
});

describe('通知預覽', () => {
  it('把提及換回 @名稱，看不到使用者 id', () => {
    expect(stripMentionTokensForPreview('@[Amy [PM]](u-3) 與 @[所有人](all) 請看')).toBe('@Amy [PM] 與 @所有人 請看');
  });

  it('依字數截斷，不會把表情符號切成一半（切一半的字元寫不進資料庫）', () => {
    const preview = toPreview('字'.repeat(139) + '😀後面');
    expect(Array.from(preview)).toHaveLength(140);
    expect(preview.endsWith('😀')).toBe(true);
  });

  it('只有空白就是空字串', () => {
    expect(toPreview('  \n ')).toBe('');
  });
});
