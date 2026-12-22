import test from 'node:test';
import assert from 'node:assert/strict';
import { TIMEFRAMES } from '../../src/xauusd/types.ts';
import {
  formatDualTimestamp,
  getTimeframeMs,
  isValidTimeframe,
} from '../../src/xauusd/timeframes.ts';

test('all 7 mandatory timeframes are supported with accurate millisecond intervals', () => {
  assert.deepEqual([...TIMEFRAMES], ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1']);
  assert.equal(getTimeframeMs('M1'), 60_000);
  assert.equal(getTimeframeMs('M5'), 300_000);
  assert.equal(getTimeframeMs('M15'), 900_000);
  assert.equal(getTimeframeMs('M30'), 1_800_000);
  assert.equal(getTimeframeMs('H1'), 3_600_000);
  assert.equal(getTimeframeMs('H4'), 14_400_000);
  assert.equal(getTimeframeMs('D1'), 86_400_000);

  assert.equal(isValidTimeframe('M15'), true);
  assert.equal(isValidTimeframe('W1'), false);
  assert.equal(isValidTimeframe('INVALID'), false);
});

test('formatDualTimestamp returns UTC and Africa/Algiers (UTC+1) strings', () => {
  const sample = Date.UTC(2026, 11, 20, 14, 30, 0);
  const dual = formatDualTimestamp(sample);
  assert.match(dual.utc, /14:30:00 UTC$/);
  assert.match(dual.algiers, /15:30:00 DZ \(UTC\+1\)$/);
});
