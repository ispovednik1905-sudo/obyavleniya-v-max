import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import { fileTypeFromFile } from 'file-type';
import { appErrors } from './errors.js';

sharp.concurrency(1);
sharp.cache(false);

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export function isPathInside(root, candidate) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  return resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${path.sep}`);
}

export function createMediaStorage({ config }) {
  const mediaDirectory = path.resolve(config.mediaDirectory);
  const tempDirectory = path.join(os.tmpdir(), 'obyavleniya-max-uploads');

  async function ensureDirectories() {
    await fs.mkdir(mediaDirectory, { recursive: true });
    await fs.mkdir(tempDirectory, { recursive: true });
  }

  async function processImage(stream) {
    await ensureDirectories();
    const tempPath = path.join(tempDirectory, `${crypto.randomUUID()}.upload`);
    try {
      await pipeline(stream, createWriteStream(tempPath, { mode: 0o600 }));
      if (stream.truncated) throw appErrors.mediaSize();

      const detected = await fileTypeFromFile(tempPath);
      if (!detected || !ALLOWED_MIME.has(detected.mime)) throw appErrors.mediaType();

      const isJpeg = detected.mime === 'image/jpeg';
      const extension = isJpeg ? '.jpg' : '.webp';
      const id = crypto.randomUUID();
      const filePath = path.join(mediaDirectory, `${id}${extension}`);

      const processor = sharp(tempPath, { animated: false })
        .rotate()
        .resize({
          width: config.mediaMaxWidth,
          height: config.mediaMaxWidth,
          fit: 'inside',
          withoutEnlargement: true,
        });
      const info = isJpeg
        ? await processor.jpeg({ quality: 82, mozjpeg: true }).toFile(filePath)
        : await processor.webp({ quality: 82 }).toFile(filePath);

      await fs.chmod(filePath, 0o600);
      if (info.size > config.mediaMaxBytes) {
        await fs.rm(filePath, { force: true });
        throw appErrors.mediaSize();
      }

      return {
        id,
        filePath,
        mimeType: isJpeg ? 'image/jpeg' : 'image/webp',
        width: info.width,
        height: info.height,
        bytes: info.size,
      };
    } finally {
      await fs.rm(tempPath, { force: true });
    }
  }

  async function removeFile(filePath) {
    if (filePath && isPathInside(mediaDirectory, filePath)) {
      await fs.rm(filePath, { force: true });
    }
  }

  return { mediaDirectory, ensureDirectories, processImage, removeFile };
}