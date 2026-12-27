import { loadConfig, toEngineConfig } from './config.ts';
import { createEngine } from './engine-factory.ts';

export interface RecallResultV3 {
  query: string;
  elapsedMs: number;
  canaryPendingCount: number;
  pinnedContext: Array<{
    id: number;
    slug: string;
    title: string;
    domainSlug: string | null;
    l0: string;
  }>;
  seeds: Array<{
    id: number;
    slug: string;
    title: string;
    type: string;
    confidence: 'green' | 'yellow' | 'red';
    score: number;
    hitCount: number;
    hubSlug: string | null;
    l0: string;
    excerpt?: string;
    breadcrumb?: string;
  }>;
  associative: Array<{
    id: number;
    slug: string;
    title: string;
    type: string;
    confidence: 'green' | 'yellow' | 'red';
    resonance: number;
    via: string[];
    l0: string;
    breadcrumb?: string;
  }>;
  macroHubs: Array<{
    hubSlug: string;
    hubTitle: string;
    domainSlug: string | null;
    hitCount: number;
    siblings: Array<{ slug: string; title: string }>;
  }>;
}

const CONF_ICON: Record<string, string> = {
  green: '🟢定稿',
  yellow: '🟡待驗',
  red: '🔴過時',
};

export const RECALL_RECENCY_HALF_LIFE_DAYS = 30;

export function computeRecencyBoost(
  updatedAt: Date | string | null | undefined,
  nowMs = Date.now(),
  halfLifeDays = RECALL_RECENCY_HALF_LIFE_DAYS,
  weight = 0.45,
): number {
  if (!updatedAt) return 0;
  const ts = updatedAt instanceof Date ? updatedAt.getTime() : Date.parse(String(updatedAt));
  if (!Number.isFinite(ts)) return 0;
  const deltaDays = Math.max(0, (nowMs - ts) / 86_400_000);
  return weight * Math.exp((-Math.LN2 * deltaDays) / halfLifeDays);
}

export function formatSupersededTombstone(supersededBy: string): string {
  return `已廢止，請改讀現行頁：${supersededBy}`;
}

function cleanExcerpt(body: string, maxLen = 240): string {
  return (body || '')
    .replace(/^#+\s+.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Thin adapter so recall's SQL reads work on any engine.
 * PostgresEngine.executeRaw delegates to bun's unsafe(); PgliteEngine to db.query().
 * Tagged-template call sites are rewritten as (sql, params) pairs.
 *
 * T defaults to `any` (not Record<string, unknown>) so the loosely-typed row
 * access in this file keeps working — matches what bun's unsafe() returned.
 */
type RawQueryable = {
  executeRaw<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
};

export async function runRecall(
  db: RawQueryable,
  query: string,
  limit = 5,
  fullMode = false,
  opts?: { readOnly?: boolean },
): Promise<RecallResultV3> {
  const t0 = Date.now();
  const q = query.trim();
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

  const seedScoreMap = new Map<string, number>();
  const rawWords = q.match(/[A-Za-z0-9_-]{2,}|[\u4e00-\u9fff]{2,}/g) || [];
  const stopWords = new Set([
    '怎麼', '如何', '什麼', '可以', '處理', '請問', '告訴', '幫我',
    '相關', '內容', '頁面', '問題', '覺得', '如果', '沒有',
  ]);
  const searchTerms = new Set<string>();
  for (const w of rawWords) {
    if (/^[A-Za-z0-9_-]+$/.test(w)) {
      searchTerms.add(w);
    } else {
      if (w.length <= 4 && !stopWords.has(w)) searchTerms.add(w);
      for (let i = 0; i <= w.length - 2; i++) {
        const bi = w.slice(i, i + 2);
        if (!stopWords.has(bi)) searchTerms.add(bi);
      }
    }
  }
  const terms = [...searchTerms].slice(0, 10);

  if (terms.length > 0) {
    const scoreExpr = terms
      .map(t => {
        const esc = t.replace(/'/g, "''");
        return `(CASE WHEN p.title ILIKE '%${esc}%' THEN 1.25 WHEN COALESCE(m.aliases,'') ILIKE '%${esc}%' THEN 0.95 WHEN p.slug ILIKE '%${esc}%' THEN 0.9 WHEN COALESCE(m.l0_abstract,'') ILIKE '%${esc}%' THEN 0.65 WHEN p.compiled_truth ILIKE '%${esc}%' THEN 0.35 ELSE 0 END)`;
      })
      .join(' + ');
    const whereExpr = terms
      .map(t => {
        const esc = t.replace(/'/g, "''");
        return `(p.title ILIKE '%${esc}%' OR COALESCE(m.aliases,'') ILIKE '%${esc}%' OR p.slug ILIKE '%${esc}%' OR p.compiled_truth ILIKE '%${esc}%')`;
      })
      .join(' OR ');

    const lexRows = await db.executeRaw(`
      SELECT
        p.id,
        p.slug,
        COALESCE(m.confidence, 'yellow') AS conf,
        (
          (${scoreExpr})
          * (CASE WHEN COALESCE(m.confidence, 'yellow') = 'red' OR COALESCE(p.frontmatter->>'superseded_by', '') <> '' THEN 0.35 ELSE 1.0 END)
          + LEAST(0.35, LN(1 + COALESCE(m.hit_count, 0)) * 0.12)
          + (
              CASE WHEN COALESCE(m.confidence, 'yellow') = 'red' OR COALESCE(p.frontmatter->>'superseded_by', '') <> '' THEN 0.0
              ELSE 0.45 * EXP(-LN(2) * GREATEST(0, EXTRACT(EPOCH FROM (NOW() - p.updated_at)) / 86400.0) / ${RECALL_RECENCY_HALF_LIFE_DAYS}.0)
              END
            )
        ) AS lscore
      FROM pages p
      LEFT JOIN gb_page_meta m ON m.page_id = p.id
      WHERE p.slug NOT LIKE 'atlas/%' AND p.slug NOT LIKE 'gbrain/%'
        AND (${whereExpr})
      ORDER BY lscore DESC, p.updated_at DESC
      LIMIT 8
    `);
    for (const r of lexRows) {
      seedScoreMap.set(r.slug, Number(r.lscore));
    }

    const topNonRed = lexRows.find((r: any) => r.conf !== 'red') || lexRows[0];
    if (topNonRed) {
      const anchorId = Number(topNonRed.id);
      const vecExpanded = await db.executeRaw(`
        WITH anchor AS (
          SELECT embedding FROM content_chunks WHERE page_id = $1 AND chunk_index = 0 AND embedding IS NOT NULL LIMIT 1
        )
        SELECT p.slug, p.updated_at, COALESCE(m.confidence, 'yellow') AS conf,
               COALESCE(p.frontmatter->>'superseded_by', '') AS superseded_by,
               ROUND((1 - (cc.embedding <=> anchor.embedding))::numeric, 4) AS sim
        FROM anchor, content_chunks cc
        JOIN pages p ON p.id = cc.page_id
        LEFT JOIN gb_page_meta m ON m.page_id = p.id
        WHERE cc.chunk_index = 0 AND cc.embedding IS NOT NULL
          AND p.id <> $1
          AND p.slug NOT LIKE 'atlas/%' AND p.slug NOT LIKE 'gbrain/%'
        ORDER BY cc.embedding <=> anchor.embedding
        LIMIT 6
      `, [anchorId]);
      const nowMs = Date.now();
      for (const v of vecExpanded) {
        const isStale = v.conf === 'red' || Boolean(String(v.superseded_by || '').trim());
        const mult = isStale ? 0.4 : 1.8;
        const recencyBonus = isStale ? 0 : computeRecencyBoost(v.updated_at, nowMs, RECALL_RECENCY_HALF_LIFE_DAYS, 0.25);
        const boost = Number(v.sim) * mult + recencyBonus;
        seedScoreMap.set(v.slug, Math.max(seedScoreMap.get(v.slug) || 0, boost));
      }
    }
  }

  let canaryPendingCount = 0;
  try {
    const [cntRow] = await db.executeRaw<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM gb_canary_queue WHERE status = 'pending'`,
    );
    canaryPendingCount = Number(cntRow?.cnt || 0);
  } catch {
    canaryPendingCount = 0;
  }

  const topSlugs = [...seedScoreMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([slug]) => slug);

  if (topSlugs.length === 0) {
    return {
      query: q,
      elapsedMs: Date.now() - t0,
      canaryPendingCount,
      pinnedContext: [],
      seeds: [],
      associative: [],
      macroHubs: [],
    };
  }

  const slugListSql = topSlugs.map(s => `'${s.replace(/'/g, "''")}'`).join(',');
  const seedRows = await db.executeRaw(`
    SELECT p.id, p.slug, p.title, p.type, COALESCE(p.compiled_truth, '') AS body,
           COALESCE(m.confidence, 'yellow') AS confidence,
           COALESCE(m.l0_abstract, '') AS l0,
           COALESCE(m.hit_count, 0)::int AS hit_count,
           COALESCE(m.domain_slug, '') AS domain_slug,
           COALESCE(m.breadcrumb, '') AS breadcrumb,
           COALESCE(p.frontmatter->>'superseded_by', '') AS superseded_by,
           hub.slug AS hub_slug
    FROM pages p
    LEFT JOIN gb_page_meta m ON m.page_id = p.id
    LEFT JOIN links bl ON bl.from_page_id = p.id AND bl.link_type = 'belongs_to'
    LEFT JOIN pages hub ON hub.id = bl.to_page_id AND hub.slug LIKE 'atlas/%'
    WHERE p.slug IN (${slugListSql})
  `);

  const seedBySlug = new Map<string, any>();
  for (const r of seedRows) {
    if (!seedBySlug.has(r.slug)) seedBySlug.set(r.slug, r);
  }

  const activeDomains = new Set<string>();
  const seeds = topSlugs
    .map(slug => seedBySlug.get(slug))
    .filter(Boolean)
    .map(r => {
      if (r.domain_slug) activeDomains.add(r.domain_slug);
      const supersededBy = String(r.superseded_by || '').trim();
      const effectiveConf = (supersededBy ? 'red' : (r.confidence || 'yellow')) as 'green' | 'yellow' | 'red';
      const effectiveBreadcrumb = r.breadcrumb || (supersededBy ? `superseded_by: ${supersededBy}` : undefined);
      return {
        id: Number(r.id),
        slug: r.slug,
        title: r.title || r.slug,
        type: r.type,
        confidence: effectiveConf,
        score: Number((seedScoreMap.get(r.slug) || 0).toFixed(3)),
        hitCount: Number(r.hit_count || 0) + (opts?.readOnly ? 0 : 1),
        hubSlug: r.hub_slug || null,
        l0: supersededBy ? formatSupersededTombstone(supersededBy) : (cleanExcerpt(r.body, 80) || r.l0 || ''),
        excerpt: supersededBy ? undefined : (fullMode ? cleanExcerpt(r.body, 320) : undefined),
        breadcrumb: effectiveBreadcrumb,
      };
    });

  const seedIds = seeds.map(s => s.id);
  const seedIdSet = new Set<number>(seedIds);
  const seedIdsSql = seedIds.join(',');

  let pinnedContext: RecallResultV3['pinnedContext'] = [];
  if (activeDomains.size > 0 && terms.length > 0) {
    const domSql = [...activeDomains].map(d => `'${d.replace(/'/g, "''")}'`).join(',');
    const pinMatchExpr = terms
      .map(t => {
        const esc = t.replace(/'/g, "''");
        return `(p.title ILIKE '%${esc}%' OR p.slug ILIKE '%${esc}%' OR COALESCE(p.compiled_truth,'') ILIKE '%${esc}%')`;
      })
      .join(' OR ');
    const pinRows = await db.executeRaw(`
      SELECT p.id, p.slug, p.title, m.domain_slug, m.l0_abstract,
             COALESCE(p.compiled_truth, '') AS body
      FROM gb_page_meta m
      JOIN pages p ON p.id = m.page_id
      WHERE m.is_pinned = TRUE AND m.domain_slug IN (${domSql})
        AND COALESCE(p.frontmatter->>'superseded_by', '') = ''
        AND (${pinMatchExpr})
      ORDER BY p.updated_at DESC, p.id DESC
      LIMIT 4
    `);
    pinnedContext = pinRows.map((r: any) => ({
      id: Number(r.id),
      slug: r.slug,
      title: r.title || r.slug,
      domainSlug: r.domain_slug,
      l0: cleanExcerpt(r.body, 80) || r.l0_abstract || '',
    }));
  }

  const hopRows = await db.executeRaw(`
    SELECT
      l.id AS link_id,
      CASE WHEN l.from_page_id IN (${seedIdsSql}) THEN l.from_page_id ELSE l.to_page_id END AS seed_id,
      CASE WHEN l.from_page_id IN (${seedIdsSql}) THEN l.to_page_id ELSE l.from_page_id END AS nb_id,
      l.link_type,
      l.context,
      COALESCE(lw.weight, 1.0) AS ltp_weight,
      EXTRACT(EPOCH FROM (NOW() - COALESCE(lw.last_activated_at, NOW()))) / 86400.0 AS days_idle,
      nb.slug, nb.title, nb.type, COALESCE(nb.compiled_truth, '') AS body,
      COALESCE(nb.frontmatter->>'superseded_by', '') AS superseded_by,
      COALESCE(m.confidence, 'yellow') AS confidence,
      COALESCE(m.l0_abstract, '') AS l0,
      COALESCE(m.breadcrumb, '') AS breadcrumb
    FROM links l
    LEFT JOIN gb_link_weights lw ON lw.link_id = l.id
    JOIN pages nb ON nb.id = (CASE WHEN l.from_page_id IN (${seedIdsSql}) THEN l.to_page_id ELSE l.from_page_id END)
    LEFT JOIN gb_page_meta m ON m.page_id = nb.id
    WHERE (l.from_page_id IN (${seedIdsSql}) OR l.to_page_id IN (${seedIdsSql}))
      AND nb.slug NOT LIKE 'atlas/%'
  `);

  const seedSlugById = new Map<number, string>(seeds.map(s => [s.id, s.slug]));
  const assocMap = new Map<number, {
    id: number; slug: string; title: string; type: string;
    confidence: 'green' | 'yellow' | 'red';
    resonance: number; viaSet: Set<string>; l0: string; body: string; breadcrumb: string;
    linkIds: number[];
  }>();

  for (const r of hopRows) {
    const nbId = Number(r.nb_id);
    if (seedIdSet.has(nbId)) continue;
    const supersededBy = String(r.superseded_by || '').trim();
    const effectiveConf = (supersededBy ? 'red' : (r.confidence || 'yellow')) as 'green' | 'yellow' | 'red';
    const cosMatch = String(r.context || '').match(/cos=([0-9.]+)/);
    const baseSim = cosMatch ? Number(cosMatch[1]) : 0.85;
    const decayFactor = Math.max(0.65, Math.pow(0.5, Number(r.days_idle || 0) / 180));
    const confPenalty = effectiveConf === 'red' ? 0.3 : 1.0;
    const edgeScore = baseSim * Number(r.ltp_weight || 1.0) * decayFactor * confPenalty;
    const viaLabel = `${seedSlugById.get(Number(r.seed_id))} --[${r.link_type || 'link'}]-->`;

    if (!assocMap.has(nbId)) {
      assocMap.set(nbId, {
        id: nbId,
        slug: r.slug,
        title: r.title || r.slug,
        type: r.type,
        confidence: effectiveConf,
        resonance: edgeScore,
        viaSet: new Set([viaLabel]),
        l0: supersededBy ? formatSupersededTombstone(supersededBy) : (cleanExcerpt(r.body, 80) || r.l0 || ''),
        body: supersededBy ? '' : r.body,
        breadcrumb: r.breadcrumb || (supersededBy ? `superseded_by: ${supersededBy}` : ''),
        linkIds: [Number(r.link_id)],
      });
    } else {
      const cur = assocMap.get(nbId)!;
      cur.resonance += edgeScore * 1.25;
      cur.viaSet.add(viaLabel);
      cur.linkIds.push(Number(r.link_id));
    }
  }

  const topAssocRaw = [...assocMap.values()]
    .sort((a, b) => b.resonance - a.resonance)
    .slice(0, 8);

  const associative = topAssocRaw.map(a => ({
    id: a.id,
    slug: a.slug,
    title: a.title,
    type: a.type,
    confidence: a.confidence,
    resonance: Number(a.resonance.toFixed(3)),
    via: [...a.viaSet],
    l0: a.l0,
    breadcrumb: a.breadcrumb || undefined,
  }));

  if (!opts?.readOnly) {
    const activatedLinkIds = [...new Set(topAssocRaw.flatMap(a => a.linkIds))];
    await Promise.all([
      db.executeRaw(`
        UPDATE gb_page_meta
        SET hit_count = hit_count + 1, last_hit_at = NOW()
        WHERE page_id IN (${seedIdsSql})
      `),
      activatedLinkIds.length > 0
        ? db.executeRaw(`
            UPDATE gb_link_weights
            SET weight = LEAST(3.0, weight + 0.08),
                hit_count = hit_count + 1,
                last_activated_at = NOW()
            WHERE link_id IN (${activatedLinkIds.join(',')})
          `)
        : Promise.resolve(),
    ]);
  }

  const hubHitCount = new Map<string, number>();
  for (const s of seeds) {
    if (s.hubSlug) hubHitCount.set(s.hubSlug, (hubHitCount.get(s.hubSlug) || 0) + 1);
  }
  const topHubSlugs = [...hubHitCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([h]) => h);

  const macroHubs: RecallResultV3['macroHubs'] = [];
  for (const hSlug of topHubSlugs) {
    const [hubInfo] = await db.executeRaw<{ id: number; slug: string; title: string; domain_slug: string | null }>(
      `
      SELECT h.id, h.slug, h.title, parent.slug AS domain_slug
      FROM pages h
      LEFT JOIN links pl ON pl.from_page_id = h.id AND pl.link_type = 'belongs_to'
      LEFT JOIN pages parent ON parent.id = pl.to_page_id
      WHERE h.slug = $1
    `,
      [hSlug],
    );
    if (!hubInfo) continue;
    const sibs = await db.executeRaw(`
      SELECT p.slug, p.title
      FROM links l
      JOIN pages p ON p.id = l.from_page_id
      WHERE l.to_page_id = ${Number(hubInfo.id)}
        AND l.link_type = 'belongs_to'
        AND p.id NOT IN (${seedIdsSql})
        AND p.slug NOT LIKE 'atlas/%'
      ORDER BY p.updated_at DESC
      LIMIT 5
    `);
    macroHubs.push({
      hubSlug: hubInfo.slug,
      hubTitle: hubInfo.title || hubInfo.slug,
      domainSlug: hubInfo.domain_slug || null,
      hitCount: hubHitCount.get(hSlug) || 1,
      siblings: sibs.map((s: any) => ({ slug: s.slug, title: s.title || s.slug })),
    });
  }

  return {
    query: q,
    elapsedMs: Date.now() - t0,
    canaryPendingCount,
    pinnedContext,
    seeds,
    associative,
    macroHubs,
  };
}

export function formatRecallText(res: RecallResultV3, opts?: { deep?: boolean }): string {
  const deep = opts?.deep ?? true;
  const lines: string[] = [];
  if (!deep) {
    lines.push(`🧠 GBrain｜「${res.query}」(${res.elapsedMs}ms)`);
    const pins = res.pinnedContext.slice(0, 2);
    if (pins.length > 0) {
      lines.push(`[置頂]`);
      for (const p of pins) lines.push(`- ${p.slug}: ${p.l0}`);
    }
    lines.push(`[核心 ${res.seeds.length}]`);
    for (const s of res.seeds) {
      lines.push(`- [${CONF_ICON[s.confidence]}] ${s.slug}（${s.title}）: ${s.l0}`);
      if (s.excerpt) lines.push(`  摘錄: ${s.excerpt}`);
    }
    const assocs = res.associative.slice(0, 3);
    if (assocs.length > 0) {
      lines.push(`[關聯 ${assocs.length}]`);
      for (const a of assocs) lines.push(`- [${CONF_ICON[a.confidence]}] ${a.slug}（${a.title}）: ${a.l0}`);
    }
    return lines.join('\n');
  }
  lines.push(`🧠 GBrain 海馬迴 v3｜查詢：「${res.query}」（耗時 ${res.elapsedMs}ms）`);
  if (res.pinnedContext.length > 0) {
    lines.push('');
    lines.push(`【0. 📌 領域置頂總綱 Pinned (${res.pinnedContext.length} 頁)】`);
    for (const p of res.pinnedContext) {
      lines.push(`  📌 [${p.domainSlug}] ${p.slug}｜L0：${p.l0}`);
    }
  }
  lines.push('');
  lines.push(`【1. 🎯 點 · 核心直擊 (${res.seeds.length} 頁｜信度與相關性分離)】`);
  for (const s of res.seeds) {
    lines.push(`  ★ [${CONF_ICON[s.confidence]} | 相關 ${s.score} | 熱度 ${s.hitCount}] ${s.slug}（${s.title}）`);
    lines.push(`    L0 結論：${s.l0}`);
    if (s.breadcrumb) lines.push(`    ⚠️ 修訂麵包屑：${s.breadcrumb}`);
    if (s.excerpt) lines.push(`    長摘錄：${s.excerpt}`);
  }
  lines.push('');
  lines.push(`【2. ⚡ 線 · 因果與突觸共振 (${res.associative.length} 頁｜含 LTP 權重)】`);
  for (const a of res.associative) {
    lines.push(`  ↔ [${CONF_ICON[a.confidence]} | 共振 ${a.resonance}] ${a.slug}（${a.title}）｜${a.via.join(' , ')}`);
    lines.push(`    L0 結論：${a.l0}`);
    if (a.breadcrumb) lines.push(`    ⚠️ 修訂麵包屑：${a.breadcrumb}`);
  }
  lines.push('');
  lines.push(`【3. 🏛️ 面 · 所屬主題門與同門脈絡 (${res.macroHubs.length} 門)】`);
  for (const m of res.macroHubs) {
    lines.push(`  🏛️ ${m.hubSlug}（${m.hubTitle}）｜延伸：${m.siblings.map(s => s.slug).join(' · ')}`);
  }
  if (res.canaryPendingCount > 0) {
    lines.push('');
    lines.push(`🛡️ [Canary 待拍板提醒] 目前有 ${res.canaryPendingCount} 筆疑似新舊重疊筆記待確認（見 gb-xray/TODO_CANARY.md 或 http://127.0.0.1:4321）。`);
  }
  return lines.join('\n');
}

export async function recallQuery(
  query: string,
  opts?: { limit?: number; full?: boolean; readOnly?: boolean; engine?: RawQueryable },
): Promise<RecallResultV3> {
  // Reuse the caller's engine when given (MCP connector already holds the
  // PGLite lock). Opening a second connection here would deadlock against the
  // very process we are running inside.
  if (opts?.engine) {
    return runRecall(opts.engine, query, opts.limit ?? 5, opts.full ?? false, {
      readOnly: opts.readOnly,
    });
  }

  const cfg = loadConfig();
  if (!cfg) throw new Error('No gbrain config found. Run: gbrain init');
  const engineCfg = toEngineConfig(cfg);
  const engine = await createEngine(engineCfg);
  await engine.connect(engineCfg);
  try {
    return await runRecall(engine, query, opts?.limit ?? 5, opts?.full ?? false, {
      readOnly: opts?.readOnly,
    });
  } finally {
    await engine.disconnect();
  }
}
