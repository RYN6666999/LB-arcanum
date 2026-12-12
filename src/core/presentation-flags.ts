/**
 * Presentation flags: output-shaping flags that belong to the CLI layer, not
 * to the operation payload.
 *
 * Example: `find_orphans` has one real param (`include_pseudo`), but the CLI
 * also accepts `--json` and `--count`. Those must be stripped *before*
 * parseOpArgs() runs, otherwise parseOpArgs would either drop them silently
 * (`--json` alone) or swallow the following token as its value
 * (`--json --count` => { json: '--count' }).
 *
 * Which flags count as presentation flags is data-driven: operations declare
 * them in `cliHints.presentationFlags`. Nothing here knows about specific
 * commands.
 */

export interface PresentationResult {
  /** Stripped presentation flags that were present, e.g. { json: true }. */
  values: Record<string, boolean>;
  /** Remaining args, in original order, with presentation flags removed. */
  rest: string[];
}

function normalize(name: string): string {
  return name.replace(/-/g, '_');
}

/**
 * Remove presentation flags from `args`.
 *
 * Behaviour:
 *   - matches at any position, any number of times;
 *   - never consumes the following token (these flags are boolean-only), so a
 *     real positional/param right after a presentation flag survives;
 *   - supports `--flag`, `--flag=true|false|1|0|yes|no`;
 *   - everything else passes through untouched, in order.
 */
export function stripPresentationFlags(
  flags: string[] | undefined,
  args: string[],
): PresentationResult {
  const values: Record<string, boolean> = {};
  if (!flags || flags.length === 0) return { values, rest: [...args] };

  const names = new Set(flags.map(normalize));
  const rest: string[] = [];

  for (const arg of args) {
    if (!arg.startsWith('--')) {
      rest.push(arg);
      continue;
    }
    const raw = arg.slice(2);
    const eq = raw.indexOf('=');
    const key = normalize(eq >= 0 ? raw.slice(0, eq) : raw);
    if (!names.has(key)) {
      rest.push(arg);
      continue;
    }
    if (eq >= 0) {
      const val = raw.slice(eq + 1).toLowerCase();
      values[key] = !(val === 'false' || val === '0' || val === 'no');
    } else {
      values[key] = true;
    }
  }

  return { values, rest };
}
