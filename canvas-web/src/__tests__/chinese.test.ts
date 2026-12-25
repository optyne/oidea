import { expect, it } from 'vitest';

type Texts = { [key: string]: string | Texts };

const locales = import.meta.glob<Texts>(
  '/node_modules/@excalidraw/excalidraw/dist/dev/locales/{en,zh-TW}-*.js',
  { eager: true },
);
/** 攤平成「hints.arrowTool → 文字」。 */
const flat = (texts: Texts, prefix = ''): [string, string][] =>
  Object.entries(texts).flatMap(([key, value]): [string, string][] =>
    typeof value === 'string' ? [[prefix + key, value]] : flat(value, `${prefix}${key}.`),
  );
const load = (code: string) => {
  const [, texts] = Object.entries(locales).find(([path]) => path.includes(`/${code}-`))!;
  return new Map(flat({ ...texts, default: {} }));
};

// 換 Excalidraw 版本後紅了：把多出來的句子補進 src/zh-TW.json
it('介面全部是繁體中文，沒有缺的句子', () => {
  const chinese = load('zh-TW');
  const missing = [...load('en').keys()].filter((key) => !chinese.get(key));
  expect(missing).toEqual([]);
});

it('素材庫不叫「資料庫」', () => {
  const chinese = load('zh-TW');
  expect(chinese.get('toolBar.library')).toBe('素材庫');
  expect([...chinese].filter(([, text]) => text.includes('資料庫'))).toEqual([]);
});
