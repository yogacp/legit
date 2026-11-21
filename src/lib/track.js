// git's %(upstream:track): "", "[ahead 1]", "[behind 7]", "[ahead 1, behind 2]" or "[gone]"
export function parseTrack(track) {
  const text = typeof track === 'string' ? track : '';
  return {
    ahead: Number(/ahead (\d+)/.exec(text)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(text)?.[1] ?? 0),
    gone: text.includes('gone'),
  };
}

export function trackText({ ahead, behind, gone }) {
  if (gone) return 'upstream gone';
  return [ahead > 0 ? `${ahead} ahead` : '', behind > 0 ? `${behind} behind` : ''].filter(Boolean).join(', ');
}
