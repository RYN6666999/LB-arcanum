import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { LATEST_VERSION, MIGRATIONS } from '../src/core/migrate.ts';
import {
  backfillPageScents,
  dropScentTables,
  getScentsForSlugs,
  markPageSuperseded,
  recordQuarantine,
  upsertPageScent,
} from '../src/core/scent/store.ts';
import {
  applyScentRescore,
  computeCueSimilarity,
  computeScentScore,
  getScentRescoreMode,
} from '../src/core/scent/scorer.ts';
import { DEFAULT_SCENT_CONFIG, type PageScentRecord } from '../src/core/scent/types.ts';
import type { SearchResult } from '../src/core/types.ts';

describe('SPEC-0005 M1 + M2-A: Information Scent Engine', () => {
  let tmpDir: string;
  let engine: PGLiteEngine;

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'gbrain-scent-test-'));
    engine = new PGLiteEngine();
    await engine.connect({ engine: 'pglite', dataDir: tmpDir });
    await engine.initSchema();
  });

  afterAll(async () => {
    await engine.disconnect();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test('migration v17 is registered as latest and creates sidecar tables', () => {
    const v17 = MIGRATIONS.find(m => m.version === 17);
    expect(v17).toBeDefined();
    expect(v17!.name).toBe('information_scent_tables');
    expect(LATEST_VERSION).toBeGreaterThanOrEqual(17);
  });

  test('M1: backfill is idempotent and never mutates core pages', async () => {
    await engine.putPage('projects/scent-v2', {
      type: 'project',
      title: '資訊氣味引擎 v2',
      compiled_truth: '新版氣味架構規格',
    });
    await engine.putPage('projects/scent-v1-old', {
      type: 'project',
      title: '舊版檢索草稿',
      compiled_truth: '已過期的舊草稿',
    });
    await engine.addTag('projects/scent-v2', 'information-scent');
    await engine.addLink('projects/scent-v2', 'projects/scent-v1-old', 'replaces', 'mentions');

    const first = await backfillPageScents(engine);
    expect(first.scanned).toBe(2);
    expect(first.created).toBe(2);
    expect(first.skipped).toBe(0);

    const second = await backfillPageScents(engine);
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(2);

    const map = await getScentsForSlugs(engine, ['projects/scent-v2']);
    const rec = map.get('projects/scent-v2');
    expect(rec).toBeDefined();
    expect(rec!.status).toBe('ACTIVE');
    expect(rec!.proximal_cues).toContain('information-scent');
    expect(rec!.scent_bridges).toContain('projects/scent-v1-old');
  });

  test('M1: markPageSuperseded flags sidecar status while preserving original page', async () => {
    const ok = await markPageSuperseded(engine, 'projects/scent-v1-old', 'projects/scent-v2');
    expect(ok).toBe(true);

    const origPage = await engine.getPage('projects/scent-v1-old');
    expect(origPage).not.toBeNull();
    expect(origPage!.compiled_truth).toBe('已過期的舊草稿');

    const map = await getScentsForSlugs(engine, ['projects/scent-v1-old']);
    const rec = map.get('projects/scent-v1-old');
    expect(rec!.status).toBe('SUPERSEDED');
    expect(rec!.superseded_by_slug).toBe('projects/scent-v2');
  });

  test('M1: Fail-Closed ACL prevents leaking private proximal_cues', async () => {
    await engine.putPage('private/secret-vault', {
      type: 'concept',
      title: '私人密碼庫',
      compiled_truth: '機密資料',
    });
    await upsertPageScent(engine, {
      slug: 'private/secret-vault',
      namespace: 'private',
      proximal_cues: ['銀行密碼', '保險箱金鑰'],
    });

    const publicView = await getScentsForSlugs(
      engine,
      ['projects/scent-v2', 'private/secret-vault'],
      ['public'],
    );
    expect(publicView.has('projects/scent-v2')).toBe(true);
    expect(publicView.has('private/secret-vault')).toBe(false);

    const emptyAclView = await getScentsForSlugs(engine, ['projects/scent-v2'], []);
    expect(emptyAclView.size).toBe(0);
  });

  test('M1: quarantine audit insert and ON DELETE CASCADE work', async () => {
    await recordQuarantine(engine, {
      target_slug: 'public/injected',
      actor: 'untrusted-agent',
      verdict: 'SUSPECT_POISON',
      reason: 'ignore previous instructions pattern detected',
      payload_hash: 'sha256-demo',
      raw_payload: { snippet: 'ignore previous instructions' },
    });
    const qRows = await engine.executeRaw<{ verdict: string }>(
      `SELECT verdict FROM scent_quarantine WHERE target_slug = $1`,
      ['public/injected'],
    );
    expect(qRows.length).toBe(1);
    expect(qRows[0].verdict).toBe('SUSPECT_POISON');

    await engine.putPage('temp/cascade-check', {
      type: 'concept',
      title: 'Cascade Check',
      compiled_truth: 'temp',
    });
    await upsertPageScent(engine, { slug: 'temp/cascade-check', proximal_cues: ['temp'] });
    await engine.deletePage('temp/cascade-check');
    const afterDelete = await getScentsForSlugs(engine, ['temp/cascade-check']);
    expect(afterDelete.size).toBe(0);
  });

  test('M2-A: scorer formula respects similarity, recency decay, and SUPERSEDED penalty', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    const freshActive: PageScentRecord = {
      page_id: 1,
      slug: 'projects/scent-v2',
      namespace: 'public',
      status: 'ACTIVE',
      superseded_by_slug: null,
      proximal_cues: ['資訊氣味', 'scent', '檢索'],
      scent_bridges: [],
      base_importance: 0.9,
      empathy_weight: 0.9,
      historical_gain: 0.8,
      hit_count: 10,
      last_hit_at: '2026-12-07T11:00:00Z',
      updated_at: '2026-12-07T11:00:00Z',
    };
    const oldSuperseded: PageScentRecord = {
      ...freshActive,
      page_id: 2,
      slug: 'projects/scent-v1-old',
      status: 'SUPERSEDED',
      superseded_by_slug: 'projects/scent-v2',
      last_hit_at: '2026-09-01T11:00:00Z',
    };

    expect(computeCueSimilarity('優化資訊氣味檢索架構', freshActive.proximal_cues)).toBeGreaterThan(0.5);

    const activeBd = computeScentScore('資訊氣味檢索', freshActive, DEFAULT_SCENT_CONFIG, now);
    const oldBd = computeScentScore('資訊氣味檢索', oldSuperseded, DEFAULT_SCENT_CONFIG, now);

    expect(activeBd.scentScore).toBeGreaterThan(0.6);
    expect(oldBd.obsoletePenalty).toBe(0.8);
    expect(oldBd.scentScore).toBeLessThan(activeBd.scentScore - 0.8);
  });

  test('M2-A: applyScentRescore honors off (L0 kill-switch), shadow, and enforce modes', () => {
    expect(getScentRescoreMode(undefined)).toBe('off');
    expect(getScentRescoreMode('0')).toBe('off');
    expect(getScentRescoreMode('shadow')).toBe('shadow');
    expect(getScentRescoreMode('1')).toBe('enforce');

    const makeResults = (): SearchResult[] => [
      {
        slug: 'projects/scent-v1-old',
        page_id: 2,
        title: '舊版',
        type: 'project',
        chunk_text: 'old',
        chunk_source: 'compiled_truth',
        chunk_id: 2,
        chunk_index: 0,
        score: 0.9,
        stale: false,
      },
      {
        slug: 'projects/scent-v2',
        page_id: 1,
        title: '新版',
        type: 'project',
        chunk_text: 'new',
        chunk_source: 'compiled_truth',
        chunk_id: 1,
        chunk_index: 0,
        score: 0.85,
        stale: false,
      },
    ];

    const scentMap = new Map<string, PageScentRecord>([
      [
        'projects/scent-v1-old',
        {
          page_id: 2,
          slug: 'projects/scent-v1-old',
          namespace: 'public',
          status: 'SUPERSEDED',
          superseded_by_slug: 'projects/scent-v2',
          proximal_cues: ['資訊氣味'],
          scent_bridges: [],
          base_importance: 0.5,
          empathy_weight: 0.5,
          historical_gain: 0.5,
          hit_count: 1,
          last_hit_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      [
        'projects/scent-v2',
        {
          page_id: 1,
          slug: 'projects/scent-v2',
          namespace: 'public',
          status: 'ACTIVE',
          superseded_by_slug: null,
          proximal_cues: ['資訊氣味', '檢索'],
          scent_bridges: [],
          base_importance: 0.9,
          empathy_weight: 0.9,
          historical_gain: 0.9,
          hit_count: 12,
          last_hit_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
    ]);

    // L0 off: zero mutation
    const rOff = makeResults();
    applyScentRescore(rOff, '資訊氣味', scentMap, { mode: 'off' });
    expect(rOff[0].score).toBe(0.9);
    expect(rOff[1].score).toBe(0.85);

    // Shadow: breakdown returned, scores untouched
    const rShadow = makeResults();
    const bdShadow = applyScentRescore(rShadow, '資訊氣味', scentMap, { mode: 'shadow', debug: false });
    expect(bdShadow.length).toBe(2);
    expect(rShadow[0].score).toBe(0.9);
    expect(rShadow[1].score).toBe(0.85);

    // Enforce: ACTIVE v2 overtakes SUPERSEDED v1
    const rEnforce = makeResults();
    applyScentRescore(rEnforce, '資訊氣味', scentMap, { mode: 'enforce', debug: false });
    rEnforce.sort((a, b) => b.score - a.score);
    expect(rEnforce[0].slug).toBe('projects/scent-v2');
    expect(rEnforce[1].slug).toBe('projects/scent-v1-old');
    expect(rEnforce[1].score).toBeCloseTo(0.9 * 0.15, 5);
  });

  test('L3 Rollback: dropScentTables removes sidecars without harming core pages', async () => {
    await dropScentTables(engine);
    const page = await engine.getPage('projects/scent-v2');
    expect(page).not.toBeNull();
    expect(page!.title).toBe('資訊氣味引擎 v2');
  });
});
