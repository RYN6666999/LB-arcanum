/**
 * SQLite FTS5 trigram + 1536d Int8 Dual-Brain Read-Only Search Sidecar (Phase 1)
 *
 * Projects GBrain (PGLite) + work-memory Markdown/JSONL into a single local
 * SQLite file (~30-35 MB) for sub-5ms unified search without mutating PGLite.
 *
 * Kill switch: set GBRAIN_SIDECAR=0 to fall back to legacy PGLite recall.ts.
 */

import { Database } from 'bun:sqlite';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { BrainEngine } from './engine.ts';
import type { RecallResultV3 } from './recall.ts';
import { computeRecencyBoost, formatSupersededTombstone } from './recall.ts';
import { embed } from './embedding.ts';

const VEC_DIM = 1536;
const SIDECAR_PATH = process.env.GBRAIN_SIDECAR_PATH
  || path.join(os.homedir(), '.gbrain', 'search-index.sqlite');
const WM_REPO = process.env.WORK_MEMORY_REPO
  || path.join(os.homedir(), 'Projects', 'work-memory');

export function isSidecarEnabled(): boolean {
  return process.env.GBRAIN_SIDECAR !== '0';
}

function cleanExcerpt(body: string, maxLen = 200): string {
  return (body || '')
    .replace(/^#+\s+.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function quantize1536Int8(raw: ArrayLike<number>): { vec: Int8Array; scale: number } {
  const len = Math.min(VEC_DIM, raw.length);
  let normSq = 0;
  for (let i = 0; i < len; i++) normSq += raw[i] * raw[i];
  const norm = Math.sqrt(normSq) || 1;
  const f = new Float32Array(VEC_DIM);
  let maxAbs = 0;
  for (let i = 0; i < len; i++) {
    const v = raw[i] / norm;
    f[i] = v;
    const a = Math.abs(v);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs / 127 || 1e-8;
  const vec = new Int8Array(VEC_DIM);
  for (let i = 0; i < VEC_DIM; i++) {
    vec[i] = Math.max(-127, Math.min(127, Math.round(f[i] / scale)));
  }
  return { vec, scale };
}

interface VecIndex {
  count: number;
  data: Int8Array; // flat contiguous: count * VEC_DIM
  scales: Float32Array;
  slugs: string[];
}

interface SidecarState {
  db: Database | null;
  vecIndex: VecIndex | null;
  ready: boolean;
  building: boolean;
  lastBuildMs: number;
  lastBuiltAt: string | null;
  gbrainDocs: number;
  wmDocs: number;
  vectors: number;
  fileSizeBytes: number;
  queries: number;
  totalQueryMs: number;
  semanticFallbacks: number;
  lastError: string | null;
}

const state: SidecarState = {
  db: null,
  vecIndex: null,
  ready: false,
  building: false,
  lastBuildMs: 0,
  lastBuiltAt: null,
  gbrainDocs: 0,
  wmDocs: 0,
  vectors: 0,
  fileSizeBytes: 0,
  queries: 0,
  totalQueryMs: 0,
  semanticFallbacks: 0,
  lastError: null,
};

// In-memory LRU cache for query embeddings (max 128 queries)
const queryEmbedCache = new Map<string, { vec: Int8Array; scale: number }>();
const QUERY_EMBED_CACHE_MAX = 128;

async function getQueryInt8Embedding(query: string): Promise<{ vec: Int8Array; scale: number } | null> {
  if (!process.env.OPENAI_API_KEY) return null;
  const cached = queryEmbedCache.get(query);
  if (cached) {
    queryEmbedCache.delete(query);
    queryEmbedCache.set(query, cached);
    return cached;
  }
  try {
    const f32 = await embed(query);
    const q = quantize1536Int8(f32);
    if (queryEmbedCache.size >= QUERY_EMBED_CACHE_MAX) {
      const first = queryEmbedCache.keys().next().value;
      if (first !== undefined) queryEmbedCache.delete(first);
    }
    queryEmbedCache.set(query, q);
    return q;
  } catch {
    return null;
  }
}

function loadVecIndexFromDb(db: Database): VecIndex {
  const rows = db.query('SELECT slug, scale, vec FROM vec_int8').all() as Array<{
    slug: string;
    scale: number;
    vec: Uint8Array;
  }>;
  const count = rows.length;
  const data = new Int8Array(count * VEC_DIM);
  const scales = new Float32Array(count);
  const slugs: string[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const r = rows[i];
    slugs[i] = r.slug;
    scales[i] = r.scale;
    const src = new Int8Array(r.vec.buffer, r.vec.byteOffset, Math.min(VEC_DIM, r.vec.byteLength));
    data.set(src, i * VEC_DIM);
  }
  return { count, data, scales, slugs };
}

function scanTopKVectors(
  vecIndex: VecIndex,
  qVec: Int8Array,
  qScale: number,
  topK: number,
  excludeSlugs?: Set<string>,
): Array<{ slug: string; sim: number }> {
  const { count, data, scales, slugs } = vecIndex;
  const bestBySlug = new Map<string, number>();

  for (let i = 0; i < count; i++) {
    const slug = slugs[i];
    if (excludeSlugs && excludeSlugs.has(slug)) continue;
    const base = i * VEC_DIM;
    let dot = 0;
    for (let k = 0; k < VEC_DIM; k++) {
      dot += qVec[k] * data[base + k];
    }
    const sim = dot * qScale * scales[i];
    const prev = bestBySlug.get(slug);
    if (prev === undefined || sim > prev) {
      bestBySlug.set(slug, sim);
    }
  }

  return [...bestBySlug.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK)
    .map(([slug, sim]) => ({ slug, sim }));
}

function collectWorkMemoryFiles(wmRepo: string): Array<{ slug: string; title: string; body: string; updatedAt: string }> {
  if (!fs.existsSync(wmRepo)) return [];
  const files: string[] = [];
  for (const single of ['memory/ACTIVE.md', 'CLAUDE.md']) {
    const p = path.join(wmRepo, single);
    if (fs.existsSync(p)) files.push(p);
  }
  for (const dir of ['memory/distilled', 'specs', 'decisions', 'timeline']) {
    const full = path.join(wmRepo, dir);
    if (!fs.existsSync(full)) continue;
    try {
      for (const f of fs.readdirSync(full)) {
        if (f.endsWith('.md') || f.endsWith('.jsonl')) {
          files.push(path.join(full, f));
        }
      }
    } catch {
      // ignore unreadable subdir
    }
  }

  const out: Array<{ slug: string; title: string; body: string; updatedAt: string }> = [];
  for (const fp of files) {
    try {
      const rel = path.relative(wmRepo, fp);
      const body = fs.readFileSync(fp, 'utf8');
      const firstH1 = body.split('\n').find(l => l.startsWith('# '))?.slice(2).trim() || path.basename(fp);
      const st = fs.statSync(fp);
      out.push({
        slug: `wm:${rel}`,
        title: firstH1,
        body,
        updatedAt: st.mtime.toISOString(),
      });
    } catch {
      // skip unreadable file
    }
  }
  return out;
}

export async function rebuildSidecar(
  engine: BrainEngine,
  opts?: { sidecarPath?: string; wmRepo?: string },
): Promise<{ ok: boolean; gbrainDocs: number; wmDocs: number; vectors: number; buildMs: number; fileSizeBytes: number; error?: string }> {
  if (state.building) {
    return {
      ok: state.ready,
      gbrainDocs: state.gbrainDocs,
      wmDocs: state.wmDocs,
      vectors: state.vectors,
      buildMs: state.lastBuildMs,
      fileSizeBytes: state.fileSizeBytes,
    };
  }
  state.building = true;
  const t0 = performance.now();
  const targetPath = opts?.sidecarPath || SIDECAR_PATH;
  const wmRepo = opts?.wmRepo || WM_REPO;
  const tmpPath = `${targetPath}.tmp.${process.pid}`;

  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    for (const p of [tmpPath, `${tmpPath}-wal`, `${tmpPath}-shm`]) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }

    const pgPages = await engine.executeRaw<{
      id: number;
      slug: string;
      title: string;
      type: string;
      body: string;
      confidence: string;
      l0: string;
      superseded_by: string;
      updated_at: string;
    }>(`
      SELECT p.id, p.slug, p.title, p.type,
             COALESCE(p.compiled_truth, '') AS body,
             COALESCE(m.confidence, 'yellow') AS confidence,
             COALESCE(m.l0_abstract, '') AS l0,
             COALESCE(p.frontmatter->>'superseded_by', '') AS superseded_by,
             p.updated_at::text AS updated_at
      FROM pages p
      LEFT JOIN gb_page_meta m ON m.page_id = p.id
      WHERE p.slug NOT LIKE 'atlas/%'
    `);

    const pgChunks = await engine.executeRaw<{
      id: number;
      page_id: number;
      slug: string;
      emb: string;
    }>(`
      SELECT cc.id, cc.page_id, p.slug, cc.embedding::text AS emb
      FROM content_chunks cc
      JOIN pages p ON p.id = cc.page_id
      WHERE cc.embedding IS NOT NULL
        AND p.slug NOT LIKE 'atlas/%'
    `);

    const wmDocs = collectWorkMemoryFiles(wmRepo);

    const tmpDb = new Database(tmpPath);
    tmpDb.run('PRAGMA journal_mode = WAL;');
    tmpDb.run('PRAGMA synchronous = NORMAL;');
    tmpDb.run(`
      CREATE TABLE docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        page_id INTEGER NOT NULL DEFAULT 0,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'concept',
        confidence TEXT NOT NULL DEFAULT 'yellow',
        superseded_by TEXT NOT NULL DEFAULT '',
        l0 TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT ''
      );
      CREATE VIRTUAL TABLE docs_fts USING fts5(
        title, slug, body,
        content='',
        tokenize='trigram'
      );
      CREATE TABLE vec_int8 (
        chunk_id INTEGER PRIMARY KEY,
        page_id INTEGER NOT NULL,
        slug TEXT NOT NULL,
        scale REAL NOT NULL,
        vec BLOB NOT NULL
      );
      CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const insDoc = tmpDb.prepare(
      'INSERT OR REPLACE INTO docs (source, page_id, slug, title, type, confidence, superseded_by, l0, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insFts = tmpDb.prepare('INSERT INTO docs_fts(rowid, title, slug, body) VALUES (?, ?, ?, ?)');
    const insVec = tmpDb.prepare('INSERT OR REPLACE INTO vec_int8 (chunk_id, page_id, slug, scale, vec) VALUES (?, ?, ?, ?, ?)');

    tmpDb.transaction(() => {
      for (const p of pgPages) {
        const l0 = p.superseded_by
          ? formatSupersededTombstone(p.superseded_by)
          : (cleanExcerpt(p.body, 140) || p.l0 || '');
        const info = insDoc.run(
          'gbrain',
          Number(p.id) || 0,
          p.slug,
          p.title || p.slug,
          p.type || 'concept',
          p.confidence || 'yellow',
          p.superseded_by || '',
          l0,
          p.updated_at || '',
        );
        insFts.run(info.lastInsertRowid, p.title || p.slug, p.slug, p.body || '');
      }
      for (const w of wmDocs) {
        const l0 = cleanExcerpt(w.body, 140);
        const info = insDoc.run(
          'work-memory',
          0,
          w.slug,
          w.title,
          'work-memory',
          'green',
          '',
          l0,
          w.updatedAt,
        );
        insFts.run(info.lastInsertRowid, w.title, w.slug, w.body);
      }
      for (const row of pgChunks) {
        try {
          const arr = JSON.parse(row.emb) as number[];
          if (!Array.isArray(arr) || arr.length === 0) continue;
          const { vec, scale } = quantize1536Int8(arr);
          insVec.run(Number(row.id), Number(row.page_id), row.slug, scale, new Uint8Array(vec.buffer));
        } catch {
          // skip malformed vector
        }
      }
      const insMeta = tmpDb.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
      insMeta.run('built_at', new Date().toISOString());
      insMeta.run('gbrain_docs', String(pgPages.length));
      insMeta.run('wm_docs', String(wmDocs.length));
      insMeta.run('vectors', String(pgChunks.length));
    })();

    tmpDb.run('PRAGMA wal_checkpoint(TRUNCATE);');
    tmpDb.run('PRAGMA journal_mode = DELETE;');
    tmpDb.close();

    // Atomic swap
    const oldDb = state.db;
    fs.renameSync(tmpPath, targetPath);
    for (const extra of [`${tmpPath}-wal`, `${tmpPath}-shm`]) {
      if (fs.existsSync(extra)) fs.unlinkSync(extra);
    }

    const newDb = new Database(targetPath, { readonly: true });
    const newVecIndex = loadVecIndexFromDb(newDb);
    const sizeBytes = fs.statSync(targetPath).size;
    const buildMs = Math.round(performance.now() - t0);

    state.db = newDb;
    state.vecIndex = newVecIndex;
    state.ready = true;
    state.lastBuildMs = buildMs;
    state.lastBuiltAt = new Date().toISOString();
    state.gbrainDocs = pgPages.length;
    state.wmDocs = wmDocs.length;
    state.vectors = newVecIndex.count;
    state.fileSizeBytes = sizeBytes;
    state.lastError = null;

    if (oldDb) {
      try { oldDb.close(); } catch { /* ignore */ }
    }

    return {
      ok: true,
      gbrainDocs: state.gbrainDocs,
      wmDocs: state.wmDocs,
      vectors: state.vectors,
      buildMs,
      fileSizeBytes: sizeBytes,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    state.lastError = msg;
    for (const p of [tmpPath, `${tmpPath}-wal`, `${tmpPath}-shm`]) {
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
    }
    return {
      ok: false,
      gbrainDocs: state.gbrainDocs,
      wmDocs: state.wmDocs,
      vectors: state.vectors,
      buildMs: Math.round(performance.now() - t0),
      fileSizeBytes: state.fileSizeBytes,
      error: msg,
    };
  } finally {
    state.building = false;
  }
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleSidecarRefresh(engine: BrainEngine, delayMs = 2000): void {
  if (!isSidecarEnabled()) return;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void rebuildSidecar(engine).then((r) => {
      if (!r.ok) {
        console.error(`[gbrain-sidecar] refresh failed: ${r.error}`);
      }
    });
  }, delayMs);
  refreshTimer.unref?.();
}

export function isSidecarReady(): boolean {
  return isSidecarEnabled() && state.ready && state.db !== null;
}

export function closeSidecar(): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  if (state.db) {
    try { state.db.close(); } catch { /* ignore */ }
    state.db = null;
  }
  state.vecIndex = null;
  state.ready = false;
}

export function getSidecarStats() {
  return {
    enabled: isSidecarEnabled(),
    ready: state.ready,
    building: state.building,
    gbrainDocs: state.gbrainDocs,
    wmDocs: state.wmDocs,
    totalDocs: state.gbrainDocs + state.wmDocs,
    vectors: state.vectors,
    fileSizeMb: Number((state.fileSizeBytes / 1048576).toFixed(2)),
    lastBuildMs: state.lastBuildMs,
    lastBuiltAt: state.lastBuiltAt,
    queries: state.queries,
    avgQueryMs: state.queries > 0 ? Number((state.totalQueryMs / state.queries).toFixed(2)) : 0,
    semanticFallbacks: state.semanticFallbacks,
    lastError: state.lastError,
  };
}

interface DocRow {
  id: number;
  source: string;
  page_id: number;
  slug: string;
  title: string;
  type: string;
  confidence: string;
  superseded_by: string;
  l0: string;
  updated_at: string;
  rank?: number;
}

function escapeFtsQuote(term: string): string {
  return '"' + term.replace(/"/g, '""') + '"';
}

function queryFts(db: Database, matchExpr: string, limit: number): DocRow[] {
  return db.query(`
    SELECT d.id, d.source, d.page_id, d.slug, d.title, d.type,
           d.confidence, d.superseded_by, d.l0, d.updated_at,
           bm25(docs_fts, 10.0, 6.0, 1.0) AS rank
    FROM docs_fts
    JOIN docs d ON d.id = docs_fts.rowid
    WHERE docs_fts MATCH ?
      AND d.superseded_by = ''
    ORDER BY rank ASC
    LIMIT ?
  `).all(matchExpr, limit) as DocRow[];
}

export async function sidecarRecall(
  query: string,
  opts?: { limit?: number; allowSemanticFallback?: boolean },
): Promise<RecallResultV3 | null> {
  if (!isSidecarReady() || !state.db) return null;
  const t0 = performance.now();
  const db = state.db;
  const q = query.trim();
  const limit = opts?.limit ?? 5;
  const allowSemantic = opts?.allowSemanticFallback !== false;

  if (!q) {
    return {
      query: q,
      elapsedMs: 0,
      canaryPendingCount: 0,
      pinnedContext: [],
      seeds: [],
      associative: [],
      macroHubs: [],
    };
  }

  const tokens = (q.match(/[A-Za-z0-9._-]{3,}|[\u4e00-\u9fff]{3,}/g) || []).slice(0, 6);
  let rows: DocRow[] = [];
  let usedSlidingWindow = false;

  // Stage 1: Exact token OR query via FTS5 trigram BM25
  if (tokens.length > 0) {
    const expr = tokens.map(escapeFtsQuote).join(' OR ');
    rows = queryFts(db, expr, Math.max(12, limit * 3));
  }

  // Stage 2: Sliding-window 3-char trigrams for long CJK compound phrases
  if (rows.length === 0) {
    const cjkRuns = q.match(/[\u4e00-\u9fff]{4,}/g) || [];
    const tris = new Set<string>();
    for (const run of cjkRuns) {
      for (let i = 0; i <= run.length - 3; i++) {
        tris.add(run.slice(i, i + 3));
        if (tris.size >= 12) break;
      }
    }
    if (tris.size > 0) {
      usedSlidingWindow = true;
      const expr = [...tris].map(escapeFtsQuote).join(' OR ');
      rows = queryFts(db, expr, Math.max(12, limit * 3));
    }
  }

  // Stage 3: Short 2-char fallback (e.g. "霧眉")
  if (rows.length === 0) {
    const shortTerms = (q.match(/[A-Za-z0-9_-]{2,}|[\u4e00-\u9fff]{2,}/g) || []).slice(0, 4);
    if (shortTerms.length > 0) {
      const pat = `%${shortTerms[0]}%`;
      rows = db.query(`
        SELECT id, source, page_id, slug, title, type,
               confidence, superseded_by, l0, updated_at, -1.0 AS rank
        FROM docs
        WHERE (title LIKE ? OR slug LIKE ? OR l0 LIKE ?)
          AND superseded_by = ''
        LIMIT ?
      `).all(pat, pat, pat, Math.max(10, limit * 2)) as DocRow[];
    }
  }

  // Check if FTS5 hit is weak (only sliding-window matched with weak BM25 or 0 hits)
  // Note: SQLite bm25() returns negative numbers; more negative = stronger match.
  const bestBm25 = rows.length > 0 ? Math.abs(Number(rows[0].rank || 0)) : 0;
  const isWeakLexical = rows.length === 0 || (usedSlidingWindow && bestBm25 < 8.0);

  let semanticHits: Array<{ slug: string; sim: number }> = [];
  if (allowSemantic && isWeakLexical && state.vecIndex && state.vecIndex.count > 0) {
    const qEmb = await getQueryInt8Embedding(q);
    if (qEmb) {
      state.semanticFallbacks += 1;
      semanticHits = scanTopKVectors(state.vecIndex, qEmb.vec, qEmb.scale, Math.max(6, limit * 2));
    }
  }

  // Merge lexical + semantic candidates with recency & confidence weighting
  const nowMs = Date.now();
  const scored = new Map<string, { row: DocRow; score: number }>();

  for (const r of rows) {
    const bm25Mag = Math.abs(Number(r.rank || 0));
    const confMult = r.confidence === 'red' ? 0.35 : 1.0;
    const recency = r.confidence === 'red' ? 0 : computeRecencyBoost(r.updated_at, nowMs, 30, 0.45);
    // Normalize BM25 magnitude gently into [0.5..5.0] range
    const baseScore = (Math.log1p(bm25Mag) * (usedSlidingWindow ? 0.85 : 1.35)) * confMult + recency;
    scored.set(r.slug, { row: r, score: baseScore });
  }

  if (semanticHits.length > 0) {
    const bySlugStmt = db.prepare(
      'SELECT id, source, page_id, slug, title, type, confidence, superseded_by, l0, updated_at FROM docs WHERE slug = ?',
    );
    for (const sh of semanticHits) {
      if (sh.sim < 0.25) continue;
      const doc = bySlugStmt.get(sh.slug) as DocRow | null;
      if (!doc || doc.superseded_by) continue;
      const confMult = doc.confidence === 'red' ? 0.35 : 1.0;
      const recency = doc.confidence === 'red' ? 0 : computeRecencyBoost(doc.updated_at, nowMs, 30, 0.3);
      const semScore = sh.sim * 4.2 * confMult + recency;
      const prev = scored.get(sh.slug);
      if (prev) {
        prev.score = Math.max(prev.score, semScore) + 0.6;
      } else {
        scored.set(sh.slug, { row: doc, score: semScore });
      }
    }
  }

  const ranked = [...scored.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const seeds: RecallResultV3['seeds'] = ranked.map(({ row, score }) => ({
    id: row.page_id || row.id,
    slug: row.slug,
    title: row.title || row.slug,
    type: row.type,
    confidence: (row.confidence === 'green' || row.confidence === 'red' ? row.confidence : 'yellow'),
    score: Number(score.toFixed(3)),
    hitCount: 0,
    hubSlug: null,
    l0: row.l0 || '',
  }));

  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  state.queries += 1;
  state.totalQueryMs += elapsedMs;

  return {
    query: q,
    elapsedMs: Math.max(0, Math.round(elapsedMs)),
    canaryPendingCount: 0,
    pinnedContext: [],
    seeds,
    associative: [],
    macroHubs: [],
  };
}
