import { describe, expect, it } from 'vitest';
import { layoutGraph } from '../src/lib/graph.js';

const c = (hash, ...parents) => ({ hash, parents });

describe('layoutGraph', () => {
  it('keeps a linear history in one lane', () => {
    const { rows, width } = layoutGraph([c('c3', 'c2'), c('c2', 'c1'), c('c1')]);
    expect(width).toBe(1);
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(rows.map((r) => r.top)).toEqual([false, true, true]);
    expect(rows.map((r) => r.outgoing)).toEqual([[0], [0], []]);
    expect(rows.every((r) => r.through.length === 0 && r.incoming.length === 0)).toBe(true);
  });

  it('opens a lane for the second parent of a merge and closes it at the fork point', () => {
    const { rows, width } = layoutGraph([c('m', 'a', 'b'), c('b', 'base'), c('a', 'base'), c('base')]);
    expect(width).toBe(2);
    const [merge, b, a, base] = rows;
    expect(merge).toMatchObject({ lane: 0, outgoing: [0, 1], top: false });
    expect(b).toMatchObject({ lane: 1, top: true, through: [0], outgoing: [1] });
    expect(a).toMatchObject({ lane: 0, top: true, through: [1], outgoing: [0] });
    expect(base).toMatchObject({ lane: 0, top: true, incoming: [1], outgoing: [] });
  });

  it('starts a new lane for a branch tip that no row above expects', () => {
    const { rows } = layoutGraph([c('main2', 'main1'), c('feat', 'main1'), c('main1')]);
    expect(rows[1]).toMatchObject({ lane: 1, top: false, through: [0] });
    expect(rows[2]).toMatchObject({ lane: 0, incoming: [1] });
  });

  it('reuses a freed column and handles unrelated roots', () => {
    const { rows } = layoutGraph([c('x2', 'x1'), c('y1'), c('x1')]);
    expect(rows[1]).toMatchObject({ lane: 1, top: false, outgoing: [], through: [0] });
    expect(rows[2]).toMatchObject({ lane: 0, top: true });
  });

  it('sends an octopus merge to several lanes', () => {
    const { rows, width } = layoutGraph([c('o', 'p1', 'p2', 'p3'), c('p3'), c('p2'), c('p1')]);
    expect(rows[0].outgoing).toEqual([0, 1, 2]);
    expect(width).toBe(3);
  });

  it('lets lines run off the page when a parent is not loaded yet', () => {
    const { rows } = layoutGraph([c('top', 'not-loaded')]);
    expect(rows[0].outgoing).toEqual([0]);
  });
});
