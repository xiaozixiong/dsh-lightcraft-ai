import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { decodePng } from '../../src/core/png.js';
import { srgbStats, hueDistance, signedHueDelta, normalizePoints, samplePatch, aggregateSamples } from '../../src/core/skin-sampler.js';
import { loadSkinToneLibrary, bandForScore, hueRangeDeviation, computeSkinTone, skinToneUnavailableNote } from '../../src/core/skin.js';
import { normalizeRect, manualFace, hasLandmarks, deriveSamplePoints, eyeTargetsFromFace, mapFaceToPreview, suggestCrop, validateAspect, applyOrientation, facePixelWidth, computePatchRadius, planPreviewSide } from '../../src/core/face.js';
import { MASK_KINDS, validateMaskSpec, validateMaskAdjust } from '../../src/core/masks.js';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makePng(width, height, pixels, colorType = 2) {
  const channels = colorType === 6 ? 4 : 3;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < stride; x++) raw[y * (stride + 1) + 1 + x] = pixels[y * stride + x];
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('decodePng decodes 8-bit RGB/RGBA PNG and rejects bad input', () => {
  const rgb = makePng(2, 2, [255,0,0, 0,255,0, 0,0,255, 255,255,255], 2);
  const d = decodePng(rgb);
  assert.equal(d.width, 2); assert.equal(d.height, 2); assert.equal(d.channels, 3); assert.equal(d.colorType, 2);
  assert.deepEqual([...d.data.subarray(0, 6)], [255,0,0,0,255,0]);
  assert.deepEqual([...d.data.subarray(6, 12)], [0,0,255,255,255,255]);
  const rgba = makePng(1, 1, [10, 20, 30, 255], 6);
  assert.equal(decodePng(rgba).channels, 4);
  assert.throws(() => decodePng(Buffer.from('nope')), (e) => e.code === 'PNG_INVALID');
});

test('skin sampler primitives compute hue/luma/chroma, point validation and patch medians', () => {
  const red = srgbStats(255, 0, 0);
  assert.equal(red.hue, 0); assert.equal(red.chroma, 1); assert.ok(Math.abs(red.luma - 54.21) < 0.01);
  assert.equal(hueDistance(350, 10), 20); assert.equal(signedHueDelta(350, 10), 20); assert.equal(signedHueDelta(10, 350), -20);
  const np = normalizePoints([{ x: 0.5, y: 0.5, label: ' cheek ' }, [0.1, 0.2]]);
  assert.equal(np[0].label, 'cheek'); assert.equal(np[1].label, 'point-2');
  assert.throws(() => normalizePoints([[1.1, 0]]), (e) => e.code === 'POINT_OUT_OF_BOUNDS');
  assert.throws(() => normalizePoints([]), (e) => e.code === 'TYPE_INVALID');
  const image = { width: 11, height: 11, channels: 3, data: Buffer.alloc(11 * 11 * 3) };
  for (let i = 0; i < image.data.length; i += 3) { image.data[i] = 200; image.data[i + 1] = 150; image.data[i + 2] = 140; }
  const p = samplePatch(image, { x: 0.5, y: 0.5, label: 'c' }, 1);
  assert.equal(p.valid, true); assert.deepEqual(p.rgb, [200, 150, 140]); assert.ok(p.luma > 150); assert.ok(p.hue > 0);
  const whiteImg = { width: 5, height: 5, channels: 3, data: Buffer.alloc(5 * 5 * 3, 255) };
  const pw = samplePatch(whiteImg, { x: 0.5, y: 0.5 }, 1);
  assert.equal(pw.valid, false); assert.equal(pw.reason, 'clipped_white');
});

test('aggregateSamples handles valid, outlier and clipped groups', () => {
  const mk = (luma, hue, chroma) => ({ label: 'p', x: 0, y: 0, luma, hue, chroma, valid: true });
  const ok = aggregateSamples([mk(200, 10, 0.1), mk(210, 12, 0.11), mk(205, 11, 0.105)]);
  assert.equal(ok.status, 'ok'); assert.equal(ok.validCount, 3); assert.equal(ok.luma, 205); assert.ok(ok.spread.luma >= 10);
  const out = aggregateSamples([mk(200, 10, 0.1), mk(205, 11, 0.1), mk(30, 300, 0.9)]);
  assert.equal(out.status, 'ok'); assert.ok(out.points.some((p) => p.reason === 'outlier')); assert.equal(out.validCount, 2);
  const white = aggregateSamples([{ ...mk(255, 0, 0), valid: false, reason: 'clipped_white' }, { ...mk(255, 0, 0), valid: false, reason: 'clipped_white' }]);
  assert.equal(white.status, 'unavailable'); assert.equal(white.reason, 'overexposed');
  assert.equal(aggregateSamples([]).reason, 'no_points');
});

test('skin tone library and naturalness score', () => {
  const lib = loadSkinToneLibrary();
  assert.equal(lib.swatches.length, 10); assert.equal(lib.groups.length, 3); assert.equal(lib.source.license, 'CC BY 4.0');
  assert.equal(bandForScore(85).id, 'natural');
  assert.equal(hueRangeDeviation(280, [0, 40]), 80);
  const natural = computeSkinTone({ status: 'ok', luma: 209.8, hue: 11.1, chroma: 0.106 });
  assert.equal(natural.status, 'ok'); assert.equal(natural.score, 96); assert.equal(natural.band, 'natural'); assert.equal(natural.nearest.id, 'MST2'); assert.equal(natural.hueInPlausibleRange, true);
  const cast = computeSkinTone({ status: 'ok', luma: 209.4, hue: 280, chroma: 0.059 });
  assert.equal(cast.status, 'ok'); assert.ok(cast.score <= 5); assert.equal(cast.hueInPlausibleRange, false);
  const unavailable = computeSkinTone({ status: 'unavailable', reason: 'overexposed' });
  assert.equal(unavailable.status, 'unavailable'); assert.equal(unavailable.score, null); assert.match(unavailable.note, /Overexposed/i);
  assert.match(skinToneUnavailableNote('clipped_white'), /clipped white/i);
});

test('face helpers: rect, sample points, crop mapping, crop suggestion', () => {
  assert.deepEqual(normalizeRect([0.1, 0.2, 0.5, 0.6]), { x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.6 });
  assert.throws(() => normalizeRect([0.5, 0.5, 0.505, 0.6]), (e) => e.code === 'VALUE_OUT_OF_RANGE');
  const mf = manualFace([0.3, 0.25, 0.7, 0.65]);
  assert.equal(hasLandmarks(mf), false);
  const pts = deriveSamplePoints(mf);
  assert.deepEqual(pts.map((p) => p.label), ['forehead', 'cheekLeft', 'cheekRight']);
  const face = { rect: { x0: 0.3006, y0: 0.2289, x1: 0.8721, y1: 0.6430 }, score: 0.9356, landmarks: [[0.5032,0.3948],[0.7454,0.4003],[0.6526,0.4829],[0.5142,0.5408],[0.7033,0.5463]], detector: 'YuNet 2023mar' };
  assert.equal(hasLandmarks(face), true);
  const lp = deriveSamplePoints(face);
  assert.equal(lp.length, 3); assert.ok(lp.every((p) => p.withinRect));
  const eyes = eyeTargetsFromFace(face, 768, 1376);
  assert.equal(eyes.length, 2); assert.equal(eyes[0].label, 'leftEye'); assert.ok(eyes[0].rx > 0);
  const mapped = mapFaceToPreview(face, { geometry: { angle: 0, rect: { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.9 } } });
  assert.equal(mapped.mapped, true); assert.ok(Math.abs(mapped.face.rect.x0 - 0.2507) < 0.002); assert.equal(mapped.clippedByCrop, false);
  assert.equal(mapFaceToPreview(face, { geometry: { angle: 2, rect: { x0: 0, y0: 0, x1: 1, y1: 1 } } }).reason, 'crop-rotated');
  const s = suggestCrop(face.rect, [4, 5], { width: 768, height: 1376, orientation: 'given' });
  assert.equal(s.aspect[0], 4); assert.equal(s.aspect[1], 5); assert.equal(s.containsFace, true);
  assert.ok(s.faceCenterYRatio >= 0.33 && s.faceCenterYRatio <= 0.5);
  assert.deepEqual(validateAspect('4:5'), [4, 5]); assert.deepEqual(validateAspect([4, 5]), [4, 5]);
  assert.throws(() => validateAspect('nope'), (e) => e.code === 'TYPE_INVALID');
  assert.deepEqual(applyOrientation([3, 2], 'auto', 768, 1376), [2, 3]);
  assert.ok(facePixelWidth(face.rect, 768) > 400);
  assert.ok(computePatchRadius(face, 572, 1024) >= 2);
  assert.ok(planPreviewSide({ face, crop: null, photoWidth: 768, photoHeight: 1376 }).side >= 1024);
});

test('mask validators reject unknown keys and out-of-range values instead of clamping', () => {
  assert.deepEqual(MASK_KINDS, ['radial', 'linear', 'luminanceRange', 'colorRange']);
  assert.ok(!MASK_KINDS.includes('rect'));
  const radial = validateMaskSpec('radial', { center: [0.5, 0.45], rx: 0.25, ry: 0.3 });
  assert.equal(radial.addParams.kind, 'radial'); assert.equal(radial.addParams.feather, 50);
  assert.throws(() => validateMaskSpec('radial', { center: [0.5, 0.45], rx: 0.25, ry: 0.3, bogus: 1 }), (e) => e.code === 'TYPE_INVALID');
  assert.throws(() => validateMaskSpec('radial', { center: [0.5, 0.45], rx: 0.25 }), (e) => e.code === 'TYPE_INVALID');
  const lr = validateMaskSpec('luminanceRange', { lo: 0.2, hi: 0.8 });
  assert.equal(lr.addParams.loFeather, 0.1);
  assert.throws(() => validateMaskSpec('luminanceRange', { lo: 0.8, hi: 0.2 }), (e) => e.code === 'VALUE_OUT_OF_RANGE');
  const cr = validateMaskSpec('colorRange', { samples: [[0.5, 0.5]] });
  assert.equal(cr.samples.length, 1);
  assert.throws(() => validateMaskSpec('colorRange', { samples: [] }), (e) => e.code === 'TYPE_INVALID');
  assert.deepEqual(validateMaskAdjust({ exposure: 0.3, contrast: 10 }), { exposure: 0.3, contrast: 10 });
  assert.throws(() => validateMaskAdjust({ contrast: 101 }), (e) => e.code === 'VALUE_OUT_OF_RANGE');
  assert.throws(() => validateMaskAdjust({ bogus: 1 }), (e) => e.code === 'UNKNOWN_CONTROL');
  assert.throws(() => validateMaskAdjust({}), (e) => e.code === 'TYPE_INVALID');
});
