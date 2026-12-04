'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  generationCost,
  mapLimit,
  parseArgs,
  roundedUsdSum,
} = require('./backfill-ai-costs');

test('defaults to a safe dry-run and parses explicit apply options', () => {
  assert.deepEqual(parseArgs([]), {
    apply: false,
    concurrency: 4,
    pageConcurrency: 4,
    contentId: null,
    limit: null,
    help: false,
  });
  assert.deepEqual(parseArgs(['--apply', '--limit=2', '--concurrency=3', '--page-concurrency=2']), {
    apply: true,
    concurrency: 3,
    pageConcurrency: 2,
    contentId: null,
    limit: 2,
    help: false,
  });
});

test('reads the billed generation cost and sums it at database precision', () => {
  assert.equal(generationCost({ data: { total_cost: 0.001234 } }), 0.001234);
  assert.equal(roundedUsdSum([0.001234, 0.000066]), 0.0013);
  assert.throws(() => generationCost({ data: {} }), /total_cost/);
});

test('limits concurrent work while preserving result order', async () => {
  let active = 0;
  let maximum = 0;
  const result = await mapLimit([1, 2, 3, 4], 2, async (value) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return value * 2;
  });
  assert.deepEqual(result, [2, 4, 6, 8]);
  assert.equal(maximum, 2);
});
