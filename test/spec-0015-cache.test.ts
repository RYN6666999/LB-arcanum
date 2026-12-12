import { describe, test, expect } from 'bun:test';
import { spawnSync } from 'child_process';
import fs from 'fs';
import {
  getWmBootSnapshot,
  invalidateWmBootCache,
  getWmBootCacheStats,
  getRecallCacheStats,
  invalidateRecallCache,
  isRecallCacheEnabled,
} from '../src/mcp/brain-tools.ts';

describe('SPEC-0015 B1/B2 cache & instant write invalidation', () => {
  test('B1 GBRAIN_CACHE=0 toggle and invalidateRecallCache', () => {
    delete process.env.GBRAIN_CACHE;
    expect(isRecallCacheEnabled()).toBe(true);
    process.env.GBRAIN_CACHE = '0';
    expect(isRecallCacheEnabled()).toBe(false);
    delete process.env.GBRAIN_CACHE;
    invalidateRecallCache();
    expect(getRecallCacheStats().size).toBe(0);
    expect(getRecallCacheStats().invalidations).toBeGreaterThanOrEqual(1);
  });

  test('B2 wm boot --fast matches direct output byte-for-byte and invalidates immediately on ACTIVE.md write', () => {
    invalidateWmBootCache();
    const directFast = spawnSync('python3', ['/Users/ryan/Projects/work-memory/scripts/wm', 'boot', '--fast'], {
      encoding: 'utf8',
      env: { ...process.env, WM_BOOT_CACHE: '0' },
    }).stdout.trimEnd();

    const snap1 = getWmBootSnapshot('fast');
    expect(snap1.ok).toBe(true);
    expect(snap1.cache).toBe('MISS');
    expect(snap1.output).toBe(directFast);

    const snap2 = getWmBootSnapshot('fast');
    expect(snap2.cache).toBe('HIT');
    expect(snap2.output).toBe(directFast);

    // Write-then-immediately-read test on ACTIVE.md
    const activePath = '/Users/ryan/Projects/work-memory/memory/ACTIVE.md';
    const origActive = fs.readFileSync(activePath, 'utf8');
    const full1 = getWmBootSnapshot('full', 3);
    expect(full1.cache).toBe('MISS');
    const full2 = getWmBootSnapshot('full', 3);
    expect(full2.cache).toBe('HIT');

    const marker = '\n<!-- SPEC-0015-WRITE-TEST -->\n';
    try {
      fs.writeFileSync(activePath, origActive + marker, 'utf8');
      const afterWrite = getWmBootSnapshot('full', 3);
      expect(afterWrite.cache).toBe('MISS');
      expect(afterWrite.output).toContain('SPEC-0015-WRITE-TEST');
    } finally {
      fs.writeFileSync(activePath, origActive, 'utf8');
    }

    const afterRestore = getWmBootSnapshot('full', 3);
    expect(afterRestore.cache).toBe('MISS');
    expect(afterRestore.output).not.toContain('SPEC-0015-WRITE-TEST');

    // Re-warm fast snapshot after ACTIVE.md mtime changed, then measure N=20 HITs
    const rewarm = getWmBootSnapshot('fast');
    expect(rewarm.cache).toBe('MISS');

    // N=20 latency check for warm fast snapshot
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      const s = getWmBootSnapshot('fast');
      times.push(performance.now() - t0);
      expect(s.cache).toBe('HIT');
    }
    times.sort((a, b) => a - b);
    const median = times[10];
    const p95 = times[18];
    console.log(`[B2 in-process N=20] median=${median.toFixed(3)}ms p95=${p95.toFixed(3)}ms stats=${JSON.stringify(getWmBootCacheStats())}`);
    expect(median).toBeLessThan(20);
  });
});
