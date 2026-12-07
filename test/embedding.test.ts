/**
 * Unit tests for embedding token truncation (WO-008).
 */
import { describe, test, expect } from 'bun:test';
import { truncateForEmbedding } from '../src/core/embedding.ts';

describe('truncateForEmbedding (WO-008)', () => {
  test('純繁體中文 8,000 字應安全截斷至 ≤ 3,600 字', () => {
    const zh = '房'.repeat(8000);
    const out = truncateForEmbedding(zh);
    expect(out.length).toBe(3600);
  });

  test('純英文 8,000 字不超過 MAX_CHARS 不被誤砍', () => {
    const en = 'a'.repeat(8000);
    const out = truncateForEmbedding(en);
    expect(out.length).toBe(8000);
  });

  test('純英文超過 8,000 字仍受 MAX_CHARS=8000 上限限制', () => {
    const en = 'a'.repeat(10000);
    const out = truncateForEmbedding(en);
    expect(out.length).toBe(8000);
  });

  test('中英混合依權重正確截斷（2000 中文 + 8000 英文）', () => {
    // 2000 中文 * 2.0 = 4000 tokens，剩下 3200 tokens 可容納 6400 個英文 ASCII 字元
    // 但因受限總字元上限 MAX_CHARS=8000，應停在 2000 + 6000 = 8000 字元
    const mixed = '中'.repeat(2000) + 'x'.repeat(8000);
    const out = truncateForEmbedding(mixed);
    expect(out.length).toBe(8000);

    // 若中文 3000 字 (6000 tokens)，剩下 1200 tokens 只容納 2400 個英文字元 → 總長 5400
    const heavyZh = '中'.repeat(3000) + 'x'.repeat(5000);
    const out2 = truncateForEmbedding(heavyZh);
    expect(out2.length).toBe(5400);
  });

  test('空字串回傳空字串', () => {
    expect(truncateForEmbedding('')).toBe('');
  });
});
