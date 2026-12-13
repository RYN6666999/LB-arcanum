import { describe, test, expect } from 'bun:test';
import {
  computeRecencyBoost,
  formatRecallText,
  formatSupersededTombstone,
  runRecall,
  RECALL_RECENCY_HALF_LIFE_DAYS,
} from '../src/core/recall.ts';

describe('GBrain recall recency weighting & superseded_by demotion', () => {
  test('computeRecencyBoost follows 30-day exponential half-life decay', () => {
    const now = Date.parse('2026-12-14T00:00:00Z');
    const fresh = computeRecencyBoost('2026-12-14T00:00:00Z', now, RECALL_RECENCY_HALF_LIFE_DAYS, 0.45);
    const half = computeRecencyBoost('2026-11-14T00:00:00Z', now, RECALL_RECENCY_HALF_LIFE_DAYS, 0.45);
    const old = computeRecencyBoost('2026-06-14T00:00:00Z', now, RECALL_RECENCY_HALF_LIFE_DAYS, 0.45);

    expect(fresh).toBeCloseTo(0.45, 4);
    expect(half).toBeCloseTo(0.225, 3);
    expect(old).toBeLessThan(0.02);
    expect(fresh).toBeGreaterThan(half);
    expect(half).toBeGreaterThan(old);
    expect(computeRecencyBoost(null, now)).toBe(0);
  });

  test('runRecall SQL applies continuous recency decay, superseded_by demotion, and updated_at DESC pins', async () => {
    const seenSql: string[] = [];
    const mockDb = {
      async executeRaw<T = any>(sql: string): Promise<T[]> {
        seenSql.push(sql);
        if (sql.includes('AS lscore')) {
          return [
            { id: 10, slug: 'distilled/recent-note', conf: 'green', lscore: 2.1 },
            { id: 11, slug: 'distilled/old-superseded', conf: 'green', lscore: 0.9 },
          ] as T[];
        }
        if (sql.includes('WITH anchor AS')) {
          return [
            {
              slug: 'distilled/vec-fresh',
              updated_at: new Date().toISOString(),
              conf: 'green',
              superseded_by: '',
              sim: 0.8,
            },
            {
              slug: 'distilled/vec-superseded',
              updated_at: new Date().toISOString(),
              conf: 'green',
              superseded_by: 'distilled/recent-note',
              sim: 0.95,
            },
          ] as T[];
        }
        if (sql.includes('gb_canary_queue')) {
          return [{ cnt: 0 }] as T[];
        }
        if (sql.includes('WHERE p.slug IN')) {
          return [
            {
              id: 10,
              slug: 'distilled/recent-note',
              title: 'Recent Note',
              type: 'note',
              body: 'Recent body',
              confidence: 'green',
              l0: 'Recent summary',
              hit_count: 1,
              domain_slug: 'engineering',
              breadcrumb: '',
              superseded_by: '',
              hub_slug: null,
            },
            {
              id: 12,
              slug: 'distilled/vec-fresh',
              title: 'Vec Fresh',
              type: 'note',
              body: 'Vec body',
              confidence: 'green',
              l0: 'Vec summary',
              hit_count: 1,
              domain_slug: 'engineering',
              breadcrumb: '',
              superseded_by: '',
              hub_slug: null,
            },
            {
              id: 11,
              slug: 'distilled/old-superseded',
              title: 'Old Superseded',
              type: 'note',
              body: 'Old body',
              confidence: 'green',
              l0: 'Old summary',
              hit_count: 1,
              domain_slug: 'engineering',
              breadcrumb: '',
              superseded_by: 'distilled/recent-note',
              hub_slug: null,
            },
            {
              id: 13,
              slug: 'distilled/vec-superseded',
              title: 'Vec Superseded',
              type: 'note',
              body: 'Old vec body',
              confidence: 'green',
              l0: 'Old vec summary',
              hit_count: 1,
              domain_slug: 'engineering',
              breadcrumb: '',
              superseded_by: 'distilled/recent-note',
              hub_slug: null,
            },
          ] as T[];
        }
        if (sql.includes('m.is_pinned = TRUE')) {
          return [
            { id: 99, slug: 'distilled/latest-pin', title: 'Latest Pin', domain_slug: 'engineering', l0_abstract: 'Latest' },
          ] as T[];
        }
        return [] as T[];
      },
    };

    const res = await runRecall(mockDb, 'recent note', 4, false, { readOnly: true });

    const lexSql = seenSql.find(s => s.includes('AS lscore')) || '';
    expect(lexSql).toContain('EXP(-LN(2)');
    expect(lexSql).toContain("superseded_by");

    const pinSql = seenSql.find(s => s.includes('m.is_pinned = TRUE')) || '';
    expect(pinSql).toContain('ORDER BY p.updated_at DESC');
    expect(pinSql).toContain("superseded_by");

    // vec-fresh (0.8 * 1.8 + ~0.25 = ~1.69) must outrank vec-superseded (0.95 * 0.4 = 0.38)
    const idxFresh = res.seeds.findIndex(s => s.slug === 'distilled/vec-fresh');
    const idxSup = res.seeds.findIndex(s => s.slug === 'distilled/vec-superseded');
    expect(idxFresh).toBeGreaterThanOrEqual(0);
    expect(idxFresh).toBeLessThan(idxSup);

    // superseded seed must display as red confidence with superseded_by breadcrumb & tombstone
    const supSeed = res.seeds.find(s => s.slug === 'distilled/old-superseded');
    expect(supSeed?.confidence).toBe('red');
    expect(supSeed?.breadcrumb).toContain('superseded_by: distilled/recent-note');
    expect(supSeed?.l0).toBe(formatSupersededTombstone('distilled/recent-note'));
    expect(supSeed?.l0).not.toContain('Old summary');
  });

  test('superseded_by pages emit concise tombstone and never leak stale seed/associative body or fullMode excerpt', async () => {
    const mockDb = {
      async executeRaw<T = any>(sql: string): Promise<T[]> {
        if (sql.includes('AS lscore')) {
          return [
            { id: 20, slug: 'policy/current-price', conf: 'green', lscore: 2.0 },
            { id: 21, slug: 'policy/old-price', conf: 'green', lscore: 0.7 },
          ] as T[];
        }
        if (sql.includes('WITH anchor AS')) return [] as T[];
        if (sql.includes('gb_canary_queue')) return [{ cnt: 0 }] as T[];
        if (sql.includes('WHERE p.slug IN')) {
          return [
            {
              id: 20,
              slug: 'policy/current-price',
              title: 'Current Price',
              type: 'note',
              body: '現行價格為 NT$3,800。',
              confidence: 'green',
              l0: '現行價格 NT$3,800',
              hit_count: 2,
              domain_slug: 'biz',
              breadcrumb: '',
              superseded_by: '',
              hub_slug: null,
            },
            {
              id: 21,
              slug: 'policy/old-price',
              title: 'Old Price',
              type: 'note',
              body: '已過期舊報價 800 元，勿引用。',
              confidence: 'green',
              l0: '舊報價 800 元',
              hit_count: 5,
              domain_slug: 'biz',
              breadcrumb: '',
              superseded_by: 'policy/current-price',
              hub_slug: null,
            },
          ] as T[];
        }
        if (sql.includes('FROM links l') && sql.includes('JOIN pages nb')) {
          return [
            {
              link_id: 501,
              seed_id: 20,
              nb_id: 22,
              link_type: 'related',
              context: 'cos=0.9',
              ltp_weight: 1.0,
              days_idle: 1,
              slug: 'policy/old-contract',
              title: 'Old Contract',
              type: 'note',
              body: '已作廢舊合約條款 9999 元。',
              superseded_by: 'policy/current-contract',
              confidence: 'green',
              l0: '舊合約 9999 元',
              breadcrumb: '',
            },
          ] as T[];
        }
        return [] as T[];
      },
    };

    const res = await runRecall(mockDb, '報價', 4, true, { readOnly: true });

    const oldSeed = res.seeds.find(s => s.slug === 'policy/old-price');
    expect(oldSeed?.confidence).toBe('red');
    expect(oldSeed?.l0).toBe('已廢止，請改讀現行頁：policy/current-price');
    expect(oldSeed?.excerpt).toBeUndefined();

    const oldAssoc = res.associative.find(a => a.slug === 'policy/old-contract');
    expect(oldAssoc?.confidence).toBe('red');
    expect(oldAssoc?.l0).toBe('已廢止，請改讀現行頁：policy/current-contract');
    expect(oldAssoc?.breadcrumb).toBe('superseded_by: policy/current-contract');

    const compactText = formatRecallText(res, { deep: false });
    const deepText = formatRecallText(res, { deep: true });
    for (const rendered of [compactText, deepText]) {
      expect(rendered).toContain('已廢止，請改讀現行頁：policy/current-price');
      expect(rendered).toContain('已廢止，請改讀現行頁：policy/current-contract');
      expect(rendered).not.toContain('800 元');
      expect(rendered).not.toContain('9999 元');
    }
  });
});
