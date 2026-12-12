import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'fs';

// Read cli.ts source for structural checks
const cliSource = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf-8');

describe('CLI structure', () => {
  test('imports operations from operations.ts', () => {
    expect(cliSource).toContain("from './core/operations.ts'");
  });

  test('builds cliOps map from operations', () => {
    expect(cliSource).toContain('cliOps');
  });

  test('CLI_ONLY set contains expected commands', () => {
    expect(cliSource).toContain("'init'");
    expect(cliSource).toContain("'upgrade'");
    expect(cliSource).toContain("'import'");
    expect(cliSource).toContain("'export'");
    expect(cliSource).toContain("'embed'");
    expect(cliSource).toContain("'serve'");
  });

  test('has formatResult function for CLI output', () => {
    expect(cliSource).toContain('function formatResult');
  });
});

describe('CLI version', () => {
  test('VERSION matches package.json', async () => {
    const { VERSION } = await import('../src/version.ts');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
    expect(VERSION).toBe(pkg.version);
  });

  test('VERSION is a valid semver string', async () => {
    const { VERSION } = await import('../src/version.ts');
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('hot-path commands share the daemon fast path', () => {
  // Structural guards: orphans, features, files, and graph-query must stay OUT
  // of CLI_ONLY (which bypasses the daemon probe and opens PGLite locally ->
  // permanent lock collision while the daemon runs).
  const cliOnlyLine = cliSource
    .split('\n')
    .find((l) => l.includes('const CLI_ONLY'))!;

  test('CLI_ONLY excludes orphans, features, files, and graph-query', () => {
    expect(cliOnlyLine).not.toContain("'orphans'");
    expect(cliOnlyLine).not.toContain("'features'");
    expect(cliOnlyLine).not.toContain("'files'");
    expect(cliOnlyLine).not.toContain("'graph-query'");
  });

  test('graph-query and files route through daemon fast path helpers', () => {
    expect(cliSource).toContain("callRemoteOp('traverse_graph'");
    expect(cliSource).toContain("callRemoteOp('file_list'");
    expect(cliSource).toContain("callRemoteOp('file_upload'");
    expect(cliSource).toContain('NO_DB_FILES_SUBCOMMANDS');
  });

  test('presentation flags are stripped before parseOpArgs', () => {
    const stripAt = cliSource.indexOf('stripPresentationFlags(op.cliHints?.presentationFlags');
    const parseAt = cliSource.indexOf('parseOpArgs(op, presentation.rest)');
    expect(stripAt).toBeGreaterThan(-1);
    expect(parseAt).toBeGreaterThan(-1);
    expect(stripAt).toBeLessThan(parseAt);
  });

  test('find_orphans case honours count > json > text precedence', () => {
    const caseAt = cliSource.indexOf("case 'find_orphans':");
    expect(caseAt).toBeGreaterThan(-1);
    const block = cliSource.slice(caseAt, caseAt + 400);
    const countAt = block.indexOf('presentation.count');
    const jsonAt = block.indexOf('presentation.json');
    const textAt = block.indexOf('formatOrphansText');
    expect(countAt).toBeGreaterThan(-1);
    expect(countAt).toBeLessThan(jsonAt);
    expect(jsonAt).toBeLessThan(textAt);
  });

  test('scan_features case honours json > text precedence', () => {
    const caseAt = cliSource.indexOf("case 'scan_features':");
    expect(caseAt).toBeGreaterThan(-1);
    const block = cliSource.slice(caseAt, caseAt + 300);
    const jsonAt = block.indexOf('presentation.json');
    const textAt = block.indexOf('formatFeaturesText');
    expect(jsonAt).toBeGreaterThan(-1);
    expect(jsonAt).toBeLessThan(textAt);
  });
});

describe('ask alias', () => {
  test('ask alias maps to query in source', () => {
    expect(cliSource).toContain("if (command === 'ask')");
    expect(cliSource).toContain("command = 'query'");
  });

  test('ask does NOT appear in --tools-json output', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', '--tools-json'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    const tools = JSON.parse(stdout);
    const names = tools.map((t: any) => t.name);
    expect(names).not.toContain('ask');
  });
});

describe('CLI dispatch integration', () => {
  test('--version outputs version', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', '--version'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    expect(stdout.trim()).toMatch(/^gbrain \d+\.\d+\.\d+/);
  });

  test('unknown command prints error and exits 1', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', 'notacommand'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stderr = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;
    expect(stderr).toContain('Unknown command: notacommand');
    expect(exitCode).toBe(1);
  });

  test('per-command --help prints usage without DB connection', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', 'get', '--help'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(stdout).toContain('Usage: gbrain get');
    expect(exitCode).toBe(0);
  });

  test('upgrade --help prints usage without running upgrade', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', 'upgrade', '--help'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(stdout).toContain('Usage: gbrain upgrade');
    expect(exitCode).toBe(0);
  });

  test('--help prints global help', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', '--help'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(stdout).toContain('USAGE');
    expect(stdout).toContain('gbrain <command>');
    expect(exitCode).toBe(0);
  });

  test('orphans --help prints presentation flags and extra help', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', 'orphans', '--help'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(stdout).toContain('Usage: gbrain orphans [options]');
    expect(stdout).toContain('--include-pseudo');
    expect(stdout).toContain('--json');
    expect(stdout).toContain('--count');
    expect(stdout).toContain('Summary line: N orphans out of M linkable pages');
    expect(exitCode).toBe(0);
  });

  test('features --help prints usage without DB connection', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', 'features', '--help'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(stdout).toContain('Usage: gbrain features [options]');
    expect(stdout).toContain('--auto-fix');
    expect(stdout).toContain('--json');
    expect(exitCode).toBe(0);
  });

  test('graph-query --help prints usage without DB connection', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', 'graph-query', '--help'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(stdout).toContain('Usage: gbrain graph-query <slug> [options]');
    expect(stdout).toContain('--type <link_type>');
    expect(exitCode).toBe(0);
  });

  test('files --help prints usage without DB connection', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', 'files', '--help'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stderr = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;
    expect(stderr).toContain('Usage: gbrain files <command> [args]');
    expect(exitCode).toBe(0);
  });

  test('formatFileListText handles empty and populated rows', async () => {
    const { formatFileListText } = await import('../src/commands/files.ts');
    expect(formatFileListText([])).toBe('No files stored.\n');
    expect(formatFileListText([], 'people/alice')).toBe('No files for page: people/alice\n');
    const out = formatFileListText([
      { page_slug: 'people/alice', filename: 'photo.jpg', size_bytes: 2048, mime_type: 'image/jpeg' },
    ]);
    expect(out).toContain('1 file(s):');
    expect(out).toContain('people/alice / photo.jpg  [2KB, image/jpeg]');
  });

  test('formatGraphQueryText formats empty and tree output', async () => {
    const { formatGraphQueryText } = await import('../src/commands/graph-query.ts');
    expect(formatGraphQueryText('people/alice', [], 'out', 'attended')).toBe(
      'No edges found from people/alice (--type attended).',
    );
    const tree = formatGraphQueryText(
      'people/alice',
      [{ from_slug: 'people/alice', to_slug: 'companies/acme', link_type: 'works_at', depth: 1 }],
      'out',
    );
    expect(tree).toContain('[depth 0] people/alice');
    expect(tree).toContain('--works_at-> companies/acme (depth 1)');
  });

  test('--tools-json outputs valid JSON with operations', async () => {
    const proc = Bun.spawn(['bun', 'run', 'src/cli.ts', '--tools-json'], {
      cwd: new URL('..', import.meta.url).pathname,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    const tools = JSON.parse(stdout);
    expect(Array.isArray(tools)).toBe(true);
    expect(tools.length).toBeGreaterThanOrEqual(30);
    expect(tools[0]).toHaveProperty('name');
    expect(tools[0]).toHaveProperty('description');
    expect(tools[0]).toHaveProperty('parameters');
  });
});
