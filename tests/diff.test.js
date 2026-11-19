import { describe, expect, it } from 'vitest';
import { classify } from '../src/lib/diff.js';

const SAMPLE = [
  'diff --git a/a.txt b/a.txt',
  'index 111..222 100644',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,2 +1,2 @@',
  ' keep',
  '-old',
  '+new',
  '--- starts with dashes but is a deleted line',
  '\\ No newline at end of file',
  '',
].join('\n');

describe('classify', () => {
  it('labels header, hunk, context, added and removed lines', () => {
    const kinds = classify(SAMPLE).rows.map((row) => row.kind);
    expect(kinds).toEqual(['meta', 'meta', 'meta', 'meta', 'hunk', 'ctx', 'del', 'add', 'del', 'meta']);
  });

  it('does not treat file headers as added or removed lines', () => {
    const rows = classify(SAMPLE).rows;
    expect(rows[2].kind).toBe('meta');
    expect(rows[3].kind).toBe('meta');
  });

  it('resets state at the next file so its headers stay headers', () => {
    const text = ['diff --git a/x b/x', '@@ -1 +1 @@', '+a', 'diff --git a/y b/y', '--- a/y', '+++ b/y', '@@ -1 +1 @@', '-b'].join('\n');
    expect(classify(text).rows.map((row) => row.kind)).toEqual(['meta', 'hunk', 'add', 'meta', 'meta', 'meta', 'hunk', 'del']);
  });

  it('caps the rendered rows and reports how many were hidden', () => {
    const text = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n');
    const result = classify(text, 4);
    expect(result.rows).toHaveLength(4);
    expect(result.hidden).toBe(6);
  });

  it('returns nothing for empty input', () => {
    expect(classify('')).toEqual({ rows: [], hidden: 0 });
  });
});
