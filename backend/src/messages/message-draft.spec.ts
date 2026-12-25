import { MAX_CONTENT_LENGTH, MessageInput, toDraft } from './message-draft';
import { limitParam, textParam, timeParam } from './page-params';

describe('toDraft：送出規則裡不必查資料庫的部分', () => {
  it('沒帶的欄位補成固定的值，附件去重', () => {
    expect(toDraft({ content: ' hi ', fileIds: ['a', 'b', 'a'], parentId: '', clientId: '' })).toEqual({
      content: ' hi ',
      type: 'text',
      metadata: null,
      parentId: null,
      clientId: null,
      fileIds: ['a', 'b'],
    });
  });

  it('長度以字計算：一萬個表情符號剛好可以', () => {
    expect(toDraft({ content: '😀'.repeat(MAX_CONTENT_LENGTH) }).content).toHaveLength(MAX_CONTENT_LENGTH * 2);
  });

  it('只有附件，或是白板，可以沒有內容', () => {
    expect(toDraft({ fileIds: ['a'] }).content).toBeNull();
    expect(toDraft({ type: 'whiteboard', content: '  ' }).content).toBeNull();
  });

  const rejection = (input: MessageInput) => {
    try {
      toDraft(input);
    } catch (err: any) {
      return err.getResponse();
    }
    throw new Error('沒有被擋下');
  };

  it('沒有內容（只有空白或 NUL 也算）→ 400 empty_message', () => {
    for (const content of [undefined, '', ' \n\t ', '\0']) {
      expect(rejection({ content })).toMatchObject({ statusCode: 400, code: 'empty_message' });
    }
  });

  it.each<[string, MessageInput]>([
    ['內容太長', { content: '字'.repeat(MAX_CONTENT_LENGTH + 1) }],
    ['系統訊息', { content: 'x', type: 'system' }],
    ['沒有這種類型', { content: 'x', type: 'html' }],
    ['附件太多', { fileIds: Array.from({ length: 11 }, (_, i) => `${i}`) }],
    ['clientId 太長', { content: 'x', clientId: 'x'.repeat(65) }],
    ['metadata 是陣列', { content: 'x', metadata: [1] }],
    ['metadata 是文字', { content: 'x', metadata: 'x' }],
    ['metadata 太大', { content: 'x', metadata: { a: 'x'.repeat(20_000) } }],
  ])('%s → 400', (_label, input) => {
    expect(rejection(input)).toMatchObject({ statusCode: 400 });
  });
});

describe('列表的網址參數', () => {
  it('limit 限制在 1～100，認不得就用預設', () => {
    const cases: Array<[unknown, number]> = [
      ['20', 20],
      ['0', 1],
      ['-3', 1],
      ['1000', 100],
      ['Infinity', 100],
      ['abc', 50],
      ['', 50],
      [undefined, 50],
      [['1', '2'], 50],
      [{ a: '1' }, 50],
    ];
    for (const [value, expected] of cases) expect([value, limitParam(value, 50)]).toEqual([value, expected]);
  });

  it('文字與時間認不得就當作沒給', () => {
    expect([textParam('a\0b'), textParam(''), textParam(['a']), textParam(undefined)]).toEqual(['ab', null, null, null]);
    expect(timeParam('2026-12-25T00:00:00.000Z')).toEqual(new Date('2026-12-25T00:00:00.000Z'));
    for (const value of ['banana', '', '+200000-01-01T00:00:00Z', '-000001-01-01T00:00:00Z', ['2026'], undefined]) {
      expect(timeParam(value)).toBeNull();
    }
  });
});
