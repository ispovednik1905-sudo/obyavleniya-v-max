import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { createMediaStorage } from '../src/upload.js';

async function withStorage(callback) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-media-'));
  const storage = createMediaStorage({
    config: { mediaDirectory: directory, mediaMaxWidth: 2000, mediaMaxBytes: 10 * 1024 * 1024 },
  });
  try {
    return await callback(storage, directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('large JPEG images are resized to 2000 px and stored as JPEG', async () => {
  await withStorage(async (storage) => {
    const input = await sharp({
      create: { width: 3000, height: 1000, channels: 3, background: '#336699' },
    })
      .jpeg()
      .toBuffer();
    const result = await storage.processImage(Readable.from(input));
    assert.equal(result.mimeType, 'image/jpeg');
    assert.equal(result.width, 2000);
    assert.ok(result.height <= 1000);
    const stat = await fs.stat(result.filePath);
    assert.ok(stat.size > 0);
    await storage.removeFile(result.filePath);
    await assert.rejects(fs.stat(result.filePath));
  });
});

test('PNG images are converted to WebP and EXIF is stripped', async () => {
  await withStorage(async (storage) => {
    const input = await sharp({
      create: { width: 200, height: 200, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } },
    })
      .png()
      .toBuffer();
    const result = await storage.processImage(Readable.from(input));
    assert.equal(result.mimeType, 'image/webp');
    const metadata = await sharp(result.filePath).metadata();
    assert.equal(metadata.exif, undefined);
  });
});

test('non-image payloads are rejected', async () => {
  await withStorage(async (storage) => {
    await assert.rejects(
      storage.processImage(Readable.from(Buffer.from('definitely not an image'))),
      (error) => error.code === 'media.type'
    );
  });
});