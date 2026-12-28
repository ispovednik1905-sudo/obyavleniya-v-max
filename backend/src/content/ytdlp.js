import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const YTDLP_BIN = process.env.YTDLP_BIN || 'yt-dlp';

function parseJsonOutput(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const lines = text.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // continue
      }
    }
  }
  return null;
}

function normalizeProbe(data) {
  if (!data || typeof data !== 'object') return null;
  const duration = Number(data.duration);
  return {
    id: data.id || null,
    title: String(data.title || '').slice(0, 300),
    uploader: String(data.uploader || data.channel || data.creator || '').slice(0, 200),
    uploaderId: data.uploader_id || null,
    webpageUrl: String(data.webpage_url || data.original_url || '').slice(0, 1000),
    extractor: String(data.extractor_key || data.extractor || '').slice(0, 80),
    duration: Number.isFinite(duration) ? duration : null,
    isLive: data.is_live === true || data.live_status === 'is_live',
    thumbnail: typeof data.thumbnail === 'string' ? data.thumbnail : null,
    license: typeof data.license === 'string' ? data.license : '',
  };
}

export async function probeYtDlp(url, options = {}) {
  const { timeoutMs = 25_000 } = options;
  try {
    const { stdout } = await execFileAsync(
      YTDLP_BIN,
      [
        '--ignore-config',
        '--no-playlist',
        '--skip-download',
        '--dump-single-json',
        '--no-warnings',
        '--socket-timeout',
        '15',
        '--retries',
        '1',
        String(url),
      ],
      { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, windowsHide: true }
    );
    return normalizeProbe(parseJsonOutput(stdout));
  } catch {
    return null;
  }
}

export async function downloadYtDlp(url, destinationDirectory, options = {}) {
  const { timeoutMs = 240_000, maxFilesize = '250M', maxDuration = 0 } = options;
  await fs.mkdir(destinationDirectory, { recursive: true });
  const outputTemplate = path.join(destinationDirectory, 'video.%(ext)s');
  const args = [
    '--ignore-config',
    '--no-playlist',
    '--no-warnings',
    '--restrict-filenames',
    '--socket-timeout',
    '20',
    '--retries',
    '3',
    '--fragment-retries',
    '3',
    '--max-filesize',
    String(maxFilesize),
    ...(Number(maxDuration) > 0
      ? [
          '--match-filter',
          '!is_live',
          '--download-sections',
          `*0-${Math.round(Number(maxDuration))}`,
          '--force-keyframes-at-cuts',
        ]
      : []),
    '--format',
    'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best',
    '--merge-output-format',
    'mp4',
    '--remux-video',
    'mp4',
    '--output',
    outputTemplate,
    '--print',
    'after_move:filepath',
    String(url),
  ];
  const { stdout } = await execFileAsync(YTDLP_BIN, args, {
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
  });
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  let filePath = lines.length ? lines[lines.length - 1] : '';
  if (!filePath || !(await fs.stat(filePath).catch(() => null))?.isFile()) {
    const files = await fs.readdir(destinationDirectory).catch(() => []);
    const candidate = files.find((name) => /^video\./i.test(name));
    filePath = candidate ? path.join(destinationDirectory, candidate) : '';
  }
  const stat = filePath ? await fs.stat(filePath).catch(() => null) : null;
  if (!filePath || !stat) throw new Error('ytdlp_output_missing');
  return {
    filePath,
    size: stat.size,
    mimeType: path.extname(filePath).toLowerCase() === '.webm' ? 'video/webm' : 'video/mp4',
  };
}
