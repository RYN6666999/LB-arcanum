import { describe, expect, test } from 'bun:test';
import { stripPresentationFlags } from '../src/core/presentation-flags.ts';

describe('stripPresentationFlags', () => {
  const flags = ['json', 'count'];

  test('passes everything through when no flags declared', () => {
    const { values, rest } = stripPresentationFlags(undefined, ['--json', 'x']);
    expect(values).toEqual({});
    expect(rest).toEqual(['--json', 'x']);
  });

  test('strips a declared flag without eating the next token', () => {
    const { values, rest } = stripPresentationFlags(flags, ['--json', '--count']);
    expect(values).toEqual({ json: true, count: true });
    expect(rest).toEqual([]);
  });

  test('strips at any position and keeps real params', () => {
    const { values, rest } = stripPresentationFlags(flags, [
      '--include-pseudo',
      '--json',
    ]);
    expect(values).toEqual({ json: true });
    expect(rest).toEqual(['--include-pseudo']);
  });

  test('order does not matter and repeated flags are idempotent', () => {
    const a = stripPresentationFlags(flags, ['--json', '--include-pseudo']);
    const b = stripPresentationFlags(flags, ['--include-pseudo', '--json']);
    expect(a.values).toEqual(b.values);
    expect(a.rest).toEqual(b.rest);
    expect(a.rest).toEqual(['--include-pseudo']);

    const repeated = stripPresentationFlags(flags, ['--json', '--json']);
    expect(repeated.values).toEqual({ json: true });
    expect(repeated.rest).toEqual([]);
  });

  test('supports --flag=value and leaves unknown flags alone', () => {
    const { values, rest } = stripPresentationFlags(flags, [
      '--json=false',
      '--count=1',
      '--other',
      'value',
    ]);
    expect(values).toEqual({ json: false, count: true });
    expect(rest).toEqual(['--other', 'value']);
  });

  test('does not match a longer flag that merely starts with a declared name', () => {
    const { values, rest } = stripPresentationFlags(['json'], ['--jsonl']);
    expect(values).toEqual({});
    expect(rest).toEqual(['--jsonl']);
  });
});
