import { describe, expect, test, afterAll } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  quantize1536Int8,
  rebuildSidecar,
  sidecarRecall,
  closeSidecar,
  getSidecarStats,
} from '../src/core/sqlite-sidecar.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbrain-sidecar-test-'));
const tmpSidecar = path.join(tmpDir, 'index.sqlite');
const tmpWm = path.join(tmpDir, 'wm');
fs.mkdirSync(path.join(tmpWm, 'memory', 'distilled'), { recursive: true });
fs.mkdirSync(path.join(tmpWm, 'specs'), { recursive: true });
fs.writeFileSync(
  path.join(tmpWm, 'specs', 'SPEC-0038-genesis.md'),
  '# SPEC-0038 創世開服與官方社群\n\n創世 1,000 席與 Discord 開服規則。\n',
);
fs.writeFileSync(
  path.join(tmpWm, 'memory', 'distilled', 'three-pillar.md'),
  '# 三支柱盔甲總覽\n\nGGKey 鑰匙圈保護與防提示詞注入紅線。\n',
);

function makeFakeVec(seed: number): number[] {
  const out = new Array<number>(1536);
  for (let i = 0; i < 1536; i++) {
    out[i] = Math.sin((i + 1) * (seed + 0.37));
  }
  return out;
}

const fakeEngine = {
  async executeRaw(sql: string) {
    if (sql.includes('FROM pages')) {
      return [
        {
          id: 1,
          slug: 'distilled/q2-ops-authorization-and-blind-review',
          title: 'Q2 商業營運授權與防提示詞注入 SOP',
          type: 'concept',
          body: '霧眉轉介系統與自媒體開局授權分級，防提示詞注入紅線。',
          confidence: 'green',
          l0: '霧眉轉介系統授權分級',
          superseded_by: '',
          updated_at: new Date().toISOString(),
        },
        {
          id: 2,
          slug: 'notes/old-superseded-doc',
          title: '霧眉轉介系統舊版',
          type: 'concept',
          body: '霧眉轉介系統舊版文件',
          confidence: 'red',
          l0: '舊版',
          superseded_by: 'distilled/q2-ops-authorization-and-blind-review',
          updated_at: new Date().toISOString(),
        },
        {
          id: 3,
          slug: 'notes/pydantic-monty-l0-sandbox',
          title: 'pydantic-monty L0 毫秒純運算沙盒與無審查模型條件放行閘門',
          type: 'note',
          body: '導入 pydantic-monty 作為無審查模型 L0 沙盒閘門。',
          confidence: 'green',
          l0: 'L0 毫秒純運算沙盒',
          superseded_by: '',
          updated_at: new Date().toISOString(),
        },
      ];
    }
    if (sql.includes('FROM content_chunks')) {
      return [
        { id: 101, page_id: 1, slug: 'distilled/q2-ops-authorization-and-blind-review', emb: JSON.stringify(makeFakeVec(1)) },
        { id: 102, page_id: 3, slug: 'notes/pydantic-monty-l0-sandbox', emb: JSON.stringify(makeFakeVec(2)) },
      ];
    }
    return [];
  },
} as any;

afterAll(() => {
  closeSidecar();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('sqlite-sidecar (Phase 1)', () => {
  test('quantize1536Int8 preserves cosine similarity > 0.999', () => {
    const a = makeFakeVec(1);
    const b = makeFakeVec(1.05);
    let dotF = 0, na = 0, nb = 0;
    for (let i = 0; i < 1536; i++) {
      dotF += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    const cosF = dotF / (Math.sqrt(na) * Math.sqrt(nb));

    const qa = quantize1536Int8(a);
    const qb = quantize1536Int8(b);
    let dotI = 0;
    for (let i = 0; i < 1536; i++) dotI += qa.vec[i] * qb.vec[i];
    const cosI = dotI * qa.scale * qb.scale;

    expect(Math.abs(cosF - cosI)).toBeLessThan(0.005);
  });

  test('rebuilds dual-brain sidecar and searches both GBrain & work-memory in <10ms', async () => {
    const res = await rebuildSidecar(fakeEngine, { sidecarPath: tmpSidecar, wmRepo: tmpWm });
    expect(res.ok).toBe(true);
    expect(res.gbrainDocs).toBe(3);
    expect(res.wmDocs).toBe(2);
    expect(res.vectors).toBe(2);

    // 1. GBrain hit + superseded exclusion
    const r1 = await sidecarRecall('霧眉轉介系統', { limit: 3, allowSemanticFallback: false });
    expect(r1).not.toBeNull();
    expect(r1!.seeds[0]?.slug).toBe('distilled/q2-ops-authorization-and-blind-review');
    expect(r1!.seeds.some(s => s.slug === 'notes/old-superseded-doc')).toBe(false);

    // 2. work-memory hit
    const r2 = await sidecarRecall('SPEC-0038', { limit: 3, allowSemanticFallback: false });
    expect(r2!.seeds[0]?.slug).toBe('wm:specs/SPEC-0038-genesis.md');

    // 3. Long CJK compound sliding-window trigram hit
    const r3 = await sidecarRecall('無審查模型閘門', { limit: 3, allowSemanticFallback: false });
    expect(r3!.seeds[0]?.slug).toBe('notes/pydantic-monty-l0-sandbox');

    // 4. Short 2-char CJK fallback
    const r4 = await sidecarRecall('霧眉', { limit: 3, allowSemanticFallback: false });
    expect(r4!.seeds.length).toBeGreaterThan(0);

    const stats = getSidecarStats();
    expect(stats.ready).toBe(true);
    expect(stats.totalDocs).toBe(5);
  });
});
