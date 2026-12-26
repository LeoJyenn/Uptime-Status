import assert from 'node:assert/strict';
import fs from 'node:fs';
import { currentLatency, recentLatency, seriesStats, latencyRows } from '../../frontend/src/admin/monitors/insights';

function monitor(overrides) {
  return {
    id: 'm1',
    num_id: 1,
    name: 'Monitor',
    type: 'http',
    target: 'https://example.com',
    interval_sec: 60,
    active: 1,
    st: 1,
    v: 10,
    checked_at: 1_700_000_000,
    uptime: 100,
    has_history: true,
    ring: [],
    days: [],
    ...overrides,
  };
}

// 1. Mixed 60s + 300s + 600s intervals: shared retention start trims slow-only left tail and fills uniform grid.
{
  const base = 1_700_000_000;
  const fastRing = Array.from({ length: 6 }, (_, i) => ({ t: base + i * 60, up: 1, ms: 20 + i }));
  const mediumRing = [
    { t: base - 1200, up: 1, ms: 1 },
    { t: base - 900, up: 1, ms: 1 },
    { t: base - 600, up: 1, ms: 1 },
    { t: base - 300, up: 1, ms: 1 },
    { t: base, up: 1, ms: 1 },
    { t: base + 300, up: 1, ms: 1 },
  ];
  const slowRing = [
    { t: base - 2400, up: 1, ms: 1 },
    { t: base - 1800, up: 1, ms: 1 },
    { t: base - 1200, up: 1, ms: 1 },
    { t: base - 600, up: 1, ms: 1 },
    { t: base, up: 1, ms: 1 },
  ];

  const series = recentLatency([
    monitor({ id: 'fast', interval_sec: 60, ring: fastRing }),
    monitor({ id: 'med', interval_sec: 300, ring: mediumRing }),
    monitor({ id: 'slow', interval_sec: 600, ring: slowRing }),
  ]);

  assert.equal(series.bucketSec, 60);
  const firstBucketT = Math.floor(base / 60) * 60;
  assert.equal(series.buckets[0].t, firstBucketT, 'must not extend left into slow-monitor-only history');
  assert.equal(series.buckets.length, 6);
  for (let i = 1; i < series.buckets.length; i += 1) {
    assert.equal(series.buckets[i].t - series.buckets[i - 1].t, 60, 'buckets must be uniformly spaced');
  }
  assert.equal(series.buckets[0].checks, 3);
  assert.equal(series.buckets[0].failures, 0);
}

// 2. Single slow monitor keeps its own history and uses its interval as bucket width.
{
  const base = 1_700_000_100;
  const ring = [
    { t: base, up: 1, ms: 40 },
    { t: base + 300, up: 1, ms: 50 },
    { t: base + 900, up: 1, ms: 60 },
  ];
  const series = recentLatency([monitor({ id: 'slow-only', interval_sec: 300, ring })]);
  assert.equal(series.bucketSec, 300);
  assert.equal(series.buckets.length, 4);
  assert.deepEqual(
    series.buckets.map((b) => ({ avg: b.avg, checks: b.checks, failures: b.failures })),
    [
      { avg: 40, checks: 1, failures: 0 },
      { avg: 50, checks: 1, failures: 0 },
      { avg: null, checks: 0, failures: 0 },
      { avg: 60, checks: 1, failures: 0 },
    ],
  );
  // Stats ignore synthetic null gap buckets.
  assert.equal(seriesStats(series.buckets.map((b) => b.avg)).avg, 50);
}

// 3. Paused, agent, push, and empty rings are excluded; all-failed rings still participate; real 0ms is preserved.
{
  const base = 1_700_000_000;
  const unsorted = [
    { t: base + 120, up: 1, ms: 0 },
    { t: base, up: 0, ms: 0 },
  ];
  const snapshot = JSON.stringify(unsorted);
  const series = recentLatency([
    monitor({ id: 'paused', active: 0, ring: [{ t: base - 3600, up: 1, ms: 1 }] }),
    monitor({ id: 'agent', type: 'agent', ring: [{ t: base - 3600, up: 1, ms: 50 }] }),
    monitor({ id: 'push', type: 'push', ring: [{ t: base - 3600, up: 1, ms: null }] }),
    monitor({ id: 'empty', ring: [] }),
    monitor({ id: 'real', interval_sec: 60, ring: unsorted }),
  ]);
  assert.equal(JSON.stringify(unsorted), snapshot, 'must not mutate input ring');
  assert.equal(series.bucketSec, 60);
  assert.equal(series.buckets.length, 3);
  assert.deepEqual(series.buckets[0], { t: Math.floor(base / 60) * 60, avg: null, checks: 1, failures: 1, pending: 0 });
  assert.deepEqual(series.buckets[1], { t: Math.floor(base / 60) * 60 + 60, avg: null, checks: 0, failures: 0, pending: 0 });
  assert.deepEqual(series.buckets[2], { t: Math.floor(base / 60) * 60 + 120, avg: 0, checks: 1, failures: 0, pending: 0 });
}

// 4. Single data point is preserved.
{
  const base = 1_700_000_040;
  const series = recentLatency([monitor({ id: 'one', interval_sec: 60, ring: [{ t: base, up: 1, ms: 12 }] })]);
  assert.equal(series.buckets.length, 1);
  assert.equal(series.buckets[0].avg, 12);
  assert.equal(series.buckets[0].checks, 1);
}

// 5. Use the server chart, not a layer of dashed links and per-bucket dots.
{
  const card = fs.readFileSync('frontend/src/admin/monitors/MonitorInsights.tsx', 'utf8');
  assert.match(card, /<HistoryChart/);
  assert.doesNotMatch(card, /trendGap|latencyGaps|<TrendChart/);
  assert.match(card, /latencyRows\(recent\)/);
  const chart = fs.readFileSync('frontend/src/components/servers/HistoryChart.tsx', 'utf8');
  assert.match(chart, /connectNulls=\{false\} dot=\{false\}/);
  assert.match(chart, /filterNull=\{!performance\}/);
}

// 6. Only measured timestamps and failure/retry breaks should be hover targets.
for (const step of [60, 300]) {
  const sample = (slot, ms, up = 1) => ({ t: slot * step, ms, up });
  const series = recentLatency([monitor({ interval_sec: step, ring: [
    sample(0, 0), sample(2, 20), sample(5, 50), sample(9, 90), sample(10, 100),
  ] })]);
  assert.deepEqual(latencyRows(series).map(row => row.value), [0, 20, 50, 90, 100]);
  assert.equal(seriesStats(series.buckets.map(b => b.avg)).avg, 52);
  // Eight checks per slot, all successful but only transition timings retained.
  const sparse = recentLatency(Array.from({ length: 8 }, (_, i) => monitor({ id: String(i), interval_sec: step,
    ring: Array.from({ length: 16 }, (_, n) => sample(n, n === 0 ? 0 : n === 15 ? 600 : null)),
  })));
  assert.equal(sparse.buckets[7].checks, 8);
  assert.equal(sparse.buckets[7].failures, 0);
  assert.deepEqual(latencyRows(sparse).map(row => [row.t, row.value]), [[0, 0], [15 * step, 600]]);
  assert.equal(sparse.buckets[7].avg, null);
  assert.equal(seriesStats(sparse.buckets.map(b => b.avg)).avg, 300);
  for (const middle of [sample(1, 10000, 0), sample(1, 10000, 4)]) {
    const split = recentLatency([monitor({ interval_sec: step, ring: [sample(0, 10), middle, sample(3, 20)] })]);
    assert.equal(split.buckets[1].avg, null);
    assert.deepEqual(latencyRows(split).map(row => row.value), [10, null, 20]);
  }
  // The screenshot: isolated legacy readings followed by regular, non-grid-aligned checks.
  const run = [80, 82, 84, 86, 90, 92, 94, 96, 98, 100].map(i => sample(i, i));
  const history = prefix => recentLatency([monitor({ interval_sec: step, ring: [...prefix, ...run] })]);
  const legacy = history([2, 23, 29, 51].map(i => sample(i, 1000)));
  assert.deepEqual(latencyRows(legacy).map(row => row.value), run.map(beat => beat.ms));
  assert.equal(legacy.buckets[0].avg, 1000, 'the underlying records are unchanged');
  assert.equal(seriesStats(latencyRows(legacy).map(row => row.value)).max, 100);
  for (const up of [0, 4]) {
    assert.equal(latencyRows(history([sample(2, 80), sample(29, null, up)]))[1].value, null);
  }
  assert.equal(latencyRows(history([sample(1, 0), sample(2, 21)]))[0].value, 0, 'keep earlier runs');
  const mixed = recentLatency([monitor({ interval_sec: step, ring: [
    sample(0, 10000, 4), sample(0, 10000, 0), sample(0, 45, 2), sample(0, 55),
  ] })]);
  assert.deepEqual(mixed.buckets[0], { t: 0, checks: 4, failures: 1, pending: 1, avg: 50 });
}
assert.equal(currentLatency([monitor({ st: 4, v: 10000 }), monitor({ st: 1, v: 0 })]), 0);

console.log('monitor-insights.test.mjs: all assertions passed');
