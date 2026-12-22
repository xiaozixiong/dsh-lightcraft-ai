import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeGain, isReliable, reliableGains, loadCalibration, saveCalibration, calibrationPath, CALIBRATION_SCHEMA } from '../../src/core/calibration.js';

test('mergeGain keeps a running mean and grows the sample count', () => {
  let e = mergeGain(null, 0.1);
  assert.deepEqual(e, { gain: 0.1, samples: 1, variance: 0 });
  e = mergeGain(e, 0.3);
  assert.equal(e.samples, 2);
  assert.ok(Math.abs(e.gain - 0.2) < 1e-12);
  e = mergeGain(e, 0.2);
  assert.equal(e.samples, 3);
  assert.ok(Math.abs(e.gain - 0.2) < 1e-12);
  assert.equal(mergeGain(e, Number.NaN), e);
  assert.equal(mergeGain(e, 0), e);
});

test('isReliable requires enough samples and rejects unstable gains', () => {
  assert.equal(isReliable({ gain: 0.1, samples: 1, variance: 0 }), false, 'one sample is not enough');
  assert.equal(isReliable({ gain: 0.1, samples: 3, variance: 0.001 }), true);
  assert.equal(isReliable({ gain: 0.1, samples: 3, variance: 0.2 }), false, 'variance far above the gain');
  assert.equal(isReliable({ gain: 0, samples: 5, variance: 0 }), false);
  assert.equal(isReliable(null), false);
});

test('reliableGains exposes only steady entries', () => {
  const gains = reliableGains({ entries: {
    'light.exposure:lumaMedian': { gain: 0.05, samples: 4, variance: 0.0001 },
    'light.contrast:lumaSpread': { gain: 0.003, samples: 1, variance: 0 },
    'wb.temp:colorCastRB': { gain: 0.0002, samples: 4, variance: 0.01 },
  } });
  assert.deepEqual(gains, { 'light.exposure:lumaMedian': 0.05 });
  assert.deepEqual(reliableGains(null), {});
});

test('loadCalibration degrades to empty on missing or corrupt files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cal-'));
  try {
    const file = calibrationPath(dir, '0.23.0');
    assert.equal(path.basename(file), '0.23.0.json');
    assert.deepEqual(loadCalibration(file, '0.23.0').entries, {});
    fs.writeFileSync(file, '{ not json');
    assert.deepEqual(loadCalibration(file, '0.23.0').entries, {});
    fs.writeFileSync(file, JSON.stringify({ schema: 'other', entries: {} }));
    assert.deepEqual(loadCalibration(file, '0.23.0').entries, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saveCalibration writes atomically and round-trips', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cal-'));
  try {
    const file = calibrationPath(dir, '0.23.0');
    saveCalibration(file, { schema: CALIBRATION_SCHEMA, profile: '0.23.0', entries: { 'a:b': { gain: 1, samples: 2, variance: 0 } } });
    const loaded = loadCalibration(file, '0.23.0');
    assert.equal(loaded.schema, CALIBRATION_SCHEMA);
    assert.ok(typeof loaded.updatedAt === 'string' && !Number.isNaN(Date.parse(loaded.updatedAt)), 'updatedAt is stamped on save');
    assert.deepEqual(loaded.entries['a:b'], { gain: 1, samples: 2, variance: 0 });
    assert.deepEqual(fs.readdirSync(dir), ['0.23.0.json'], 'no temp file left behind');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
