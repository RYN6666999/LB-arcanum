/**
 * Ternary Hash Search tests — 三進制哈希的容錯能力 + 接線驗證。
 *
 * 核心主張：三進制簽名靠「字元/雙字元組合重疊」做到錯字 / 同義 / 免分詞容錯，
 * 這是 gbrain ts_rank('simple') 對中文搜不到的洞。
 */
import { describe, test, expect } from 'bun:test';
import { sentenceSig, ternaryCosine, charTernaryVec, charOverlapScore, TERNARY_DIM } from '../src/core/search/ternary.ts';
import { applyTernaryRescore, ternaryFallbackSearch, ternaryEnabled, clearTitleCache } from '../src/core/search/hybrid.ts';
import type { BrainEngine } from '../src/core/engine.ts';
import type { SearchResult } from '../src/core/types.ts';

describe('ternarySig dimension', () => {
  test('輸出 64 維，值域 {-1,0,+1}', () => {
    const sig = sentenceSig('氣候變遷');
    expect(sig).toHaveLength(TERNARY_DIM);
    for (const v of sig) expect(v).toBeOneOf([-1, 0, 1]);
  });

  test('charTernaryVec 也是 64 維', () => {
    expect(charTernaryVec('氣')).toHaveLength(TERNARY_DIM);
  });
});

describe('錯字容錯 (核心價值)', () => {
  test('錯字「汽候」 vs 正確「氣候」 相似度 > 純無關字', () => {
    const target = sentenceSig('氣候變遷影響農業');
    const typo = sentenceSig('汽候變遷影響農業');   // 氣→汽 錯字
    const unrelated = sentenceSig('今天天氣很好');   // 無關句
    expect(ternaryCosine(typo, target)).toBeGreaterThan(ternaryCosine(unrelated, target));
  });

  test('完整重複 => 高相似度 (通常下限 0.7)', () => {
    const a = sentenceSig('記憶檢索系統優化');
    const b = sentenceSig('記憶檢索系統優化');
    expect(ternaryCosine(a, b)).toBeGreaterThan(0.7);
  });
});

describe('同義 / 免分詞容忍', () => {
  test('同義替換仍相關（「天氣」→「氣候」相鄰字元重疊）', () => {
    const target = sentenceSig('本週天氣轉涼');
    const synonym = sentenceSig('本週氣候轉涼');   // 天→氣候，部分字元重疊
    const unrelated = sentenceSig('股票市場漲跌');
    expect(ternaryCosine(synonym, target)).toBeGreaterThan(ternaryCosine(unrelated, target));
  });
});

describe('長度無關性', () => {
  test('相同內容不同長度 padding 不影響主訊號', () => {
    const short = sentenceSig('房仲銷售');
    const long = sentenceSig('關於房仲銷售這件事情的完整討論');
    // 兩者都含「房仲銷售」，相似度應高於與完全無關的句子
    const unrelated = sentenceSig('量子物理與天文望遠鏡');
    expect(ternaryCosine(long, short)).toBeGreaterThan(ternaryCosine(unrelated, short));
  });
});

function makeResult(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    slug: 'p', page_id: 1, title: 'T', type: 'concept',
    chunk_text: '', chunk_source: 'compiled_truth',
    chunk_id: 1, chunk_index: 0, score: 0, stale: false,
    ...overrides,
  };
}

describe('applyTernaryRescore 接線（在真實檢索管線中提升錯字結果）', () => {
  test('錯字 chunk 分數上升（三進制 boost 生效）', () => {
    const typoChunk = makeResult({ slug: 'typo', chunk_text: '氣候變遷影響台灣農業收成', score: 0.5 });
    const results = [typoChunk];
    const before = typoChunk.score;
    applyTernaryRescore(results, '汽候變遷');
    expect(results[0].score).toBeGreaterThan(before);
  });

  test('完全無關時分數完全不變（不誤傷）', () => {
    const unrelatedChunk = makeResult({ slug: 'u', chunk_text: '量子物理與星空觀測', score: 0.8 });
    const results = [unrelatedChunk];
    const before = unrelatedChunk.score;
    applyTernaryRescore(results, '汽候變遷');
    expect(results[0].score).toBe(before);  // 無關 cosine -0.03，低於門檻，不動
  });

  test('內文未含關鍵字但標題錯字命中時仍會 boost', () => {
    const titleHit = makeResult({
      slug: 't1',
      title: '氣候變遷應對指南',
      chunk_text: '這一段內文完全沒有出現那四個字，只談一般概念。',
      score: 0.5,
    });
    const before = titleHit.score;
    applyTernaryRescore([titleHit], '汽候變遷');
    expect(titleHit.score).toBeGreaterThan(before);
  });

  test('GBRAIN_TERNARY=0 關閉開關時不修改分數', () => {
    const prev = process.env.GBRAIN_TERNARY;
    process.env.GBRAIN_TERNARY = '0';
    try {
      expect(ternaryEnabled()).toBe(false);
      const chunk = makeResult({ slug: 'typo', chunk_text: '氣候變遷影響台灣農業收成', score: 0.5 });
      applyTernaryRescore([chunk], '汽候變遷');
      expect(chunk.score).toBe(0.5);
    } finally {
      if (prev === undefined) delete process.env.GBRAIN_TERNARY;
      else process.env.GBRAIN_TERNARY = prev;
    }
  });
});

describe('bigram 字序與大型腦庫兩階段精排 (WO-005)', () => {
  test('bigram hash 區分字序（「上海故事」vs「海上故事」向量不同）', () => {
    const a = sentenceSig('上海故事研究');
    const b = sentenceSig('海上故事研究');
    expect(a).not.toEqual(b);
  });

  test('charOverlapScore 錯字目標頁高於干擾頁', () => {
    const hit = charOverlapScore('非暴力溝同', '非暴力溝通技巧指南');
    const noise = charOverlapScore('非暴力溝同', '如何溝通與團隊協作方法');
    expect(hit).toBeGreaterThan(noise);
  });

  test('ternaryFallbackSearch 在多干擾頁下能撈回錯字目標並帶出正確 type 與 offset', async () => {
    const titles = Array.from({ length: 120 }, (_, i) => ({
      slug: `noise/page-${i}`,
      title: `筆記整理與溝通方法第 ${i} 篇`,
      type: 'concept',
    }));
    titles.splice(60, 0, {
      slug: 'guide/nonviolent-comm',
      title: '非暴力溝通核心技巧',
      type: 'project',
    });

    const mockEngine = {
      getAllPageTitles: async () => titles,
      getChunks: async (slug: string) => ([{
        id: 101,
        page_id: 9,
        chunk_index: 0,
        chunk_text: `Chunk for ${slug}`,
        chunk_source: 'compiled_truth' as const,
      }]),
    } as unknown as BrainEngine;

    const top = await ternaryFallbackSearch(mockEngine, '非暴力溝同', 3, 0);
    expect(top.length).toBeGreaterThan(0);
    expect(top[0].slug).toBe('guide/nonviolent-comm');
    expect(top[0].type).toBe('project');

    const paged = await ternaryFallbackSearch(mockEngine, '非暴力溝同', 3, 1);
    expect(paged[0]?.slug).not.toBe('guide/nonviolent-comm');
  });

  test('標題快取 60 秒內不重複呼叫 getAllPageTitles，chunks=0 時以 getPage 備援 (WO-006)', async () => {
    let titleCalls = 0;
    const mockEngine = {
      getAllPageTitles: async () => {
        titleCalls++;
        return [{ slug: 'log/zero-chunk', title: 'Hippocampus Memory MCP v0.4 紀錄', type: 'log' }];
      },
      getChunks: async () => [],
      getPage: async (slug: string) => ({
        id: 77,
        slug,
        title: 'Hippocampus Memory MCP v0.4 紀錄',
        type: 'log',
        compiled_truth: '這是零切塊頁面的摘要內容',
      }),
    } as unknown as BrainEngine;

    const r1 = await ternaryFallbackSearch(mockEngine, 'Hippocampus Memory MCP v0.4', 5, 0);
    const r2 = await ternaryFallbackSearch(mockEngine, 'Hippocampus Memory MCP v0.4', 5, 0);
    expect(titleCalls).toBe(1);
    expect(r1.length).toBe(1);
    expect(r1[0].slug).toBe('log/zero-chunk');
    expect(r1[0].chunk_text).toContain('零切塊頁面');
    expect(r2.length).toBe(1);

    clearTitleCache(mockEngine);
    await ternaryFallbackSearch(mockEngine, 'Hippocampus Memory MCP v0.4', 5, 0);
    expect(titleCalls).toBe(2);
  });
});