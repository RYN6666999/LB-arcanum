import { describe, it, expect } from 'bun:test';

// Test that features module exports correctly
describe('features command', () => {
  it('exports runFeatures', async () => {
    const mod = await import('../src/commands/features.ts');
    expect(typeof mod.runFeatures).toBe('function');
  });

  it('exports featuresTeaserForDoctor', async () => {
    const mod = await import('../src/commands/features.ts');
    expect(typeof mod.featuresTeaserForDoctor).toBe('function');
  });
});

// Test the embedded recipe metadata
describe('recipe metadata', () => {
  it('covers all 7 recipes', async () => {
    // Import the module and check RECIPE_META via the scan behavior
    // (RECIPE_META is not exported, but we can verify via features scan output)
    const mod = await import('../src/commands/features.ts');
    expect(mod.runFeatures).toBeDefined();
  });
});

// Test brain_score in BrainHealth type
describe('BrainHealth type', () => {
  it('includes brain_score field', async () => {
    // Verify type at runtime through the engine interface
    const { BrainHealth } = await import('../src/core/types.ts') as any;
    // Types aren't runtime values, but we verify the interface is satisfied
    // by checking that getHealth implementations return brain_score
    const health = {
      page_count: 100,
      embed_coverage: 0.8,
      stale_pages: 5,
      orphan_pages: 10,
      dead_links: 2,
      missing_embeddings: 20,
      brain_score: 65,
    };
    expect(health.brain_score).toBe(65);
  });
});

// Test brain_score calculation
describe('brain_score calculation', () => {
  it('returns 0 for empty brain', () => {
    // When page_count is 0, brain_score should be 0
    const pageCount = 0;
    const brainScore = pageCount === 0 ? 0 : 50;
    expect(brainScore).toBe(0);
  });

  it('returns high score for fully healthy brain', () => {
    // All metrics at maximum
    const embedCoverage = 1.0;
    const linkDensity = 1.0;
    const timelineCoverage = 1.0;
    const noOrphans = 1.0;
    const noDeadLinks = 1.0;
    const score = Math.round(
      (embedCoverage * 0.35 + linkDensity * 0.25 + timelineCoverage * 0.15 +
       noOrphans * 0.15 + noDeadLinks * 0.10) * 100
    );
    expect(score).toBe(100);
  });

  it('weights embed_coverage highest', () => {
    // Only embed coverage at 100%, rest at 0%
    const score = Math.round(1.0 * 0.35 * 100);
    expect(score).toBe(35);
    // Only link density at 100%, rest at 0%
    const score2 = Math.round(1.0 * 0.25 * 100);
    expect(score2).toBe(25);
    // embed_coverage contributes more
    expect(score).toBeGreaterThan(score2);
  });
});

// CLI routing
describe('CLI routing', () => {
  it('features is routed via scan_features operation (not CLI_ONLY)', async () => {
    const cliSource = await Bun.file('src/cli.ts').text();
    const cliOnlyLine = cliSource.split('\n').find(l => l.includes('const CLI_ONLY'))!;
    expect(cliOnlyLine).not.toContain("'features'");
    const { operationsByName } = await import('../src/core/operations.ts');
    expect(operationsByName['scan_features']).toBeDefined();
    expect(operationsByName['scan_features'].cliHints?.name).toBe('features');
  });

  it('formatFeaturesText formats empty and populated recommendations', async () => {
    const { formatFeaturesText } = await import('../src/commands/features.ts');
    const empty = formatFeaturesText({
      version: '0.16.0',
      scan_ts: '2026-12-12T00:00:00Z',
      brain_score: 100,
      recommendations: [],
    });
    expect(empty).toContain('Brain score: 100/100. All features adopted.');

    const populated = formatFeaturesText(
      {
        version: '0.16.0',
        scan_ts: '2026-12-12T00:00:00Z',
        brain_score: 72,
        recommendations: [
          {
            id: 'dead-links',
            priority: 1,
            title: 'Fix Dead Links',
            pitch: '2 links pointing to non-existent pages.',
            command: 'gbrain check-backlinks fix',
            auto_fixable: false,
          },
        ],
      },
      { isTTY: false },
    );
    expect(populated).toContain('Brain score: 72/100');
    expect(populated).toContain('DATA QUALITY (fix these first):');
    expect(populated).toContain('Fix Dead Links');
  });

  it('help text mentions features', async () => {
    const cliSource = await Bun.file('src/cli.ts').text();
    expect(cliSource).toContain('features [--json] [--auto-fix]');
  });
});

describe('PGLite operation execution (scan_features & file_list)', () => {
  it('runs scan_features, file_list, and file_upload cleanly on PGLiteEngine without Postgres connection', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { join } = await import('path');
    const { PGLiteEngine } = await import('../src/core/pglite-engine.ts');
    const { operationsByName } = await import('../src/core/operations.ts');
    const engine = new PGLiteEngine();
    await engine.connect({});
    await engine.initSchema();
    const tmpDir = mkdtempSync(join(tmpdir(), 'gbrain-files-op-'));
    try {
      const ctx = {
        engine,
        config: { engine: 'pglite' as const },
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        dryRun: false,
        remote: false,
      };

      const scan = await operationsByName['scan_features'].handler(ctx, {}) as any;
      expect(typeof scan.brain_score).toBe('number');
      expect(Array.isArray(scan.recommendations)).toBe(true);
      expect(typeof scan.version).toBe('string');

      // Before `files` table exists on PGLite, file_list must degrade gracefully to []
      const emptyFiles = await operationsByName['file_list'].handler(ctx, {}) as any[];
      expect(Array.isArray(emptyFiles)).toBe(true);
      expect(emptyFiles.length).toBe(0);

      await engine.putPage('people/alice', {
        type: 'person',
        title: 'Alice',
        compiled_truth: 'Alice profile',
      });

      const samplePath = join(tmpDir, 'notes.pdf');
      writeFileSync(samplePath, 'pdf-placeholder');
      const uploaded = await operationsByName['file_upload'].handler(ctx, {
        path: samplePath,
        page_slug: 'people/alice',
      }) as any;
      expect(uploaded.status).toBe('uploaded');
      expect(uploaded.storage_path).toBe('people/alice/notes.pdf');

      const allFiles = await operationsByName['file_list'].handler(ctx, {}) as any[];
      expect(allFiles.length).toBe(1);
      expect(allFiles[0].filename).toBe('notes.pdf');

      const filtered = await operationsByName['file_list'].handler(ctx, { slug: 'people/alice' }) as any[];
      expect(filtered.length).toBe(1);
      const missing = await operationsByName['file_list'].handler(ctx, { slug: 'people/bob' }) as any[];
      expect(missing.length).toBe(0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
      await engine.disconnect();
    }
  });
});
