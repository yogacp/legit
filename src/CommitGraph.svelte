<script>
  let { row, columns, head = false } = $props();

  const LANE = 14;
  const MAX_LANES = 10;
  const x = (i) => i * LANE + LANE / 2;
  const color = (i) => (i < 6 ? `var(--lane-${i})` : 'var(--muted)');
  const width = $derived(Math.min(columns, MAX_LANES) * LANE);
</script>

<svg class="graph" {width} height="100%" aria-hidden="true">
  {#each row.through as i (i)}
    <line x1={x(i)} x2={x(i)} y1="0" y2="100%" stroke={color(i)} />
  {/each}
  {#if row.top}
    <line x1={x(row.lane)} x2={x(row.lane)} y1="0" y2="50%" stroke={color(row.lane)} />
  {/if}
  {#each row.incoming as i (i)}
    <line x1={x(i)} x2={x(row.lane)} y1="0" y2="50%" stroke={color(i)} />
  {/each}
  {#each row.outgoing as i (i)}
    <line x1={x(row.lane)} x2={x(i)} y1="50%" y2="100%" stroke={color(i)} />
  {/each}
  {#if head}
    <circle cx={x(row.lane)} cy="50%" r="5" class="head" stroke={color(row.lane)} />
  {:else}
    <circle cx={x(row.lane)} cy="50%" r="4" fill={color(row.lane)} class="node" />
  {/if}
</svg>

<style>
  .graph {
    flex: none;
    display: block;
    overflow: hidden;
  }
  line {
    stroke-width: 2;
    stroke-linecap: round;
  }
  .node {
    stroke: var(--card);
    stroke-width: 2;
  }
  .head {
    fill: var(--card);
    stroke-width: 2.5;
  }
</style>
