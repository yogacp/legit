import { describe, expect, it } from 'vitest';
import { parseTrack, trackText } from '../src/lib/track.js';

describe('parseTrack', () => {
  it.each([
    ['', { ahead: 0, behind: 0, gone: false }],
    ['[ahead 1]', { ahead: 1, behind: 0, gone: false }],
    ['[behind 7]', { ahead: 0, behind: 7, gone: false }],
    ['[ahead 12, behind 345]', { ahead: 12, behind: 345, gone: false }],
    ['[gone]', { ahead: 0, behind: 0, gone: true }],
    [undefined, { ahead: 0, behind: 0, gone: false }],
    [null, { ahead: 0, behind: 0, gone: false }],
  ])('reads %j', (input, expected) => {
    expect(parseTrack(input)).toEqual(expected);
  });

  it('words it for screen readers and tooltips', () => {
    expect(trackText(parseTrack('[ahead 2, behind 7]'))).toBe('2 ahead, 7 behind');
    expect(trackText(parseTrack('[behind 1]'))).toBe('1 behind');
    expect(trackText(parseTrack('[gone]'))).toBe('upstream gone');
    expect(trackText(parseTrack(''))).toBe('');
  });
});
