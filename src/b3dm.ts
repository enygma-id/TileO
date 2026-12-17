import { createReadStream, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { JobError } from './types.js';

export function isStandaloneModel(filename: string) {
  return /\.(glb|b3dm)$/i.test(filename);
}

export async function b3dmGlbRange(path: string) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const header = Buffer.alloc(28);
    if ((await file.read(header, 0, 28, 0)).bytesRead !== 28 ||
        header.toString('ascii', 0, 4) !== 'b3dm' || header.readUInt32LE(4) !== 1 ||
        header.readUInt32LE(8) !== size) {
      throw new JobError('INVALID_INPUT', 'Expected a B3DM version 1 tile with a complete header.');
    }
    const start = 28 + header.readUInt32LE(12) + header.readUInt32LE(16) +
      header.readUInt32LE(20) + header.readUInt32LE(24);
    if (start + 20 > size || (await file.read(header, 0, 20, start)).bytesRead !== 20 ||
        header.toString('ascii', 0, 4) !== 'glTF' || header.readUInt32LE(4) !== 2 ||
        header.toString('ascii', 16, 20) !== 'JSON') {
      throw new JobError('INVALID_INPUT', 'The B3DM must contain an embedded GLB 2.0 model.');
    }
    const length = header.readUInt32LE(8);
    const padding = size - start - length;
    if (length < 22 || header.readUInt32LE(12) > length - 20 || padding < 0 || padding > 7) {
      throw new JobError('INVALID_INPUT', 'The embedded GLB has an invalid length.');
    }
    return { start, end: start + length - 1 };
  } finally {
    await file.close();
  }
}

export async function extractB3dmGlb(source: string, target: string, signal: AbortSignal) {
  const range = await b3dmGlbRange(source);
  await pipeline(createReadStream(source, range), createWriteStream(target, { flags: 'wx' }), { signal });
}
