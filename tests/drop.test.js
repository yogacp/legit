import { describe, expect, it } from 'vitest';
import { droppedFolder } from '../src/lib/drop.js';

describe('droppedFolder', () => {
  it('takes the first valid path and counts the rest', () => {
    expect(droppedFolder(['/Users/me/work'])).toEqual({ path: '/Users/me/work', extra: 0 });
    expect(droppedFolder(['/a', '/b', '/c'])).toEqual({ path: '/a', extra: 2 });
    expect(droppedFolder([42, '', null, '/ok', 'x\0y'])).toEqual({ path: '/ok', extra: 0 });
  });

  it('ignores anything that is not a list of paths', () => {
    for (const input of [undefined, null, 'path', {}, [], [''], [1, 2], ['a'.repeat(5000)]]) {
      expect(droppedFolder(input)).toBe(null);
    }
  });

  it('never keeps more than twenty', () => {
    expect(droppedFolder(Array.from({ length: 50 }, (_, i) => `/p${i}`))).toEqual({ path: '/p0', extra: 19 });
  });
});
