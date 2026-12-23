import zlib from 'node:zlib';
import { GradeError } from './errors.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PIXELS = 64_000_000;

/**
 * Minimal PNG decoder for the read-only previews LightCraft returns: 8-bit, non-interlaced RGB (colour type 2)
 * or RGBA (colour type 6). Anything else is rejected explicitly instead of guessing.
 */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new GradeError('PNG_INVALID', 'PNG data must be a Buffer');
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new GradeError('PNG_INVALID', 'not a PNG file (bad signature)');
  }
  let offset = 8;
  let ihdr = null;
  const idats = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    if (dataStart + length + 4 > buffer.length) throw new GradeError('PNG_INVALID', 'truncated PNG chunk');
    if (type === 'IHDR') {
      if (length < 13) throw new GradeError('PNG_INVALID', 'PNG IHDR chunk is too short');
      ihdr = {
        width: buffer.readUInt32BE(dataStart),
        height: buffer.readUInt32BE(dataStart + 4),
        bitDepth: buffer[dataStart + 8],
        colorType: buffer[dataStart + 9],
        compression: buffer[dataStart + 10],
        filter: buffer[dataStart + 11],
        interlace: buffer[dataStart + 12],
      };
    } else if (type === 'IDAT') {
      idats.push(buffer.subarray(dataStart, dataStart + length));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataStart + length + 4;
  }
  if (!ihdr) throw new GradeError('PNG_INVALID', 'PNG is missing its IHDR header');
  const channels = ihdr.colorType === 6 ? 4 : ihdr.colorType === 2 ? 3 : 0;
  if (!channels || ihdr.bitDepth !== 8 || ihdr.interlace !== 0 || ihdr.compression !== 0 || ihdr.filter !== 0) {
    throw new GradeError('PNG_UNSUPPORTED', `unsupported PNG format (bitDepth=${ihdr.bitDepth}, colorType=${ihdr.colorType}, interlace=${ihdr.interlace})`, {
      details: { bitDepth: ihdr.bitDepth, colorType: ihdr.colorType, interlace: ihdr.interlace },
    });
  }
  if (!(ihdr.width > 0 && ihdr.height > 0) || ihdr.width * ihdr.height > MAX_PIXELS) {
    throw new GradeError('PNG_INVALID', 'PNG dimensions are missing or too large');
  }
  if (!idats.length) throw new GradeError('PNG_INVALID', 'PNG has no image data');
  const stride = ihdr.width * channels;
  const expected = (stride + 1) * ihdr.height;
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idats));
  } catch (error) {
    throw new GradeError('PNG_INVALID', `PNG image data could not be decompressed: ${error.message}`);
  }
  if (raw.length < expected) throw new GradeError('PNG_INVALID', 'PNG image data is shorter than expected');
  const data = Buffer.alloc(stride * ihdr.height);
  let pos = 0;
  for (let y = 0; y < ihdr.height; y++) {
    const filter = raw[pos++];
    const rowStart = pos;
    pos += stride;
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const A = x >= channels ? data[out + x - channels] : 0;
      const B = y > 0 ? data[out - stride + x] : 0;
      const C = x >= channels && y > 0 ? data[out - stride + x - channels] : 0;
      let v = raw[rowStart + x];
      switch (filter) {
        case 0: break;
        case 1: v += A; break;
        case 2: v += B; break;
        case 3: v += (A + B) >> 1; break;
        case 4: {
          const p = A + B - C;
          const pa = Math.abs(p - A);
          const pb = Math.abs(p - B);
          const pc = Math.abs(p - C);
          v += pa <= pb && pa <= pc ? A : pb <= pc ? B : C;
          break;
        }
        default:
          throw new GradeError('PNG_INVALID', `unknown PNG filter type ${filter} on row ${y}`);
      }
      data[out + x] = v & 0xff;
    }
  }
  return { width: ihdr.width, height: ihdr.height, channels, colorType: ihdr.colorType, data };
}
