import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createPlusVibeClient } from './plusvibe.js';

const execFileAsync = promisify(execFile);
const PYTHON_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../python');

export function cyrillicRatio(text) {
  const letters = String(text || '').match(/[A-Za-zА-Яа-яЁё]/g) || [];
  if (!letters.length) return 0;
  const cyr = letters.filter((ch) => /[А-Яа-яЁё]/.test(ch)).length;
  return cyr / letters.length;
}

export function isRussianTranscript(transcript) {
  const data = transcript && typeof transcript === 'object' ? transcript : {};
  if (String(data.language || '').toLowerCase() === 'ru') return true;
  return cyrillicRatio(data.text || '') >= 0.8;
}

export function countWords(text) {
  return String(text || '')
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean).length;
}

export async function probeAudio(filePath) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', filePath],
      { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const video = streams.find((item) => item.codec_type === 'video');
    const audio = streams.find((item) => item.codec_type === 'audio');
    const duration = Number(parsed.format?.duration) || (video ? Number(video.duration) : null);
    let meanVolume = null;
    if (audio) {
      try {
        const vol = await execFileAsync(
          'ffmpeg',
          ['-v', 'info', '-t', '30', '-i', filePath, '-vn', '-af', 'volumedetect', '-f', 'null', '-'],
          { timeout: 60_000, maxBuffer: 10 * 1024 * 1024 }
        );
        const match = /mean_volume:\s*(-?[\d.]+)\s*dB/i.exec(vol.stderr || '');
        meanVolume = match ? Number(match[1]) : null;
      } catch {
        meanVolume = null;
      }
    }
    return {
      hasVideo: Boolean(video),
      hasAudio: Boolean(audio),
      width: video?.width ? Number(video.width) : null,
      height: video?.height ? Number(video.height) : null,
      duration,
      meanVolumeDb: meanVolume,
    };
  } catch {
    return { hasVideo: false, hasAudio: false, width: null, height: null, duration: null, meanVolumeDb: null };
  }
}

export async function extractWav(filePath, outPath, seconds = 40) {
  await execFileAsync(
    'ffmpeg',
    ['-y', '-t', String(seconds), '-i', filePath, '-vn', '-ac', '1', '-ar', '16000', outPath],
    { timeout: 90_000, maxBuffer: 10 * 1024 * 1024 }
  );
}

export async function transcribeAudio(wavPath, options = {}) {
  const model = options.model || 'small';
  try {
    const { stdout } = await execFileAsync('python3', [path.join(PYTHON_DIR, 'transcribe.py'), wavPath, model], {
      timeout: options.timeoutMs || 180_000,
      maxBuffer: 20 * 1024 * 1024,
      cwd: PYTHON_DIR,
    });
    const parsed = JSON.parse(String(stdout || '{}'));
    return {
      language: String(parsed.language || ''),
      languageProbability: Number(parsed.language_probability) || 0,
      segments: Array.isArray(parsed.segments) ? parsed.segments : [],
      text: String(parsed.text || '').trim(),
    };
  } catch (error) {
    throw new Error(`whisper_failed: ${String(error?.stderr || error?.message || error).slice(0, 300)}`, {
      cause: error,
    });
  }
}

export async function translateSegments(ctx, segments, channel) {
  if (!ctx.plusvibe) ctx.plusvibe = createPlusVibeClient({ config: ctx.config });
  const client = ctx.plusvibe;
  const model = String(channel?.text_model || '').trim() || ctx.config.plusvibeTextModel;
  const texts = segments.map((item) => item.text);
  const result = await client.chatJson({
    model,
    messages: [
      {
        role: 'system',
        content:
          'Translate each subtitle segment into natural Russian. Keep the exact number and order of segments. Return JSON only: {"segments":["перевод 1","перевод 2"]}. Do not add explanations.',
      },
      { role: 'user', content: JSON.stringify({ segments: texts }).slice(0, 12000) },
    ],
    maxTokens: 3000,
    temperature: 0.2,
  });
  const translated = Array.isArray(result?.obj?.segments) ? result.obj.segments.map((item) => String(item || '').trim()) : [];
  if (translated.length !== segments.length) {
    throw new Error('translate_segments_mismatch');
  }
  return segments.map((item, index) => ({ ...item, text: translated[index] || item.text }));
}

function srtTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const ms = Math.round((total - Math.floor(total)) * 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const pad = (value, size = 2) => String(value).padStart(size, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function buildSrt(segments) {
  return segments
    .map((item, index) => `${index + 1}\n${srtTime(item.start)} --> ${srtTime(item.end)}\n${item.text}\n`)
    .join('\n');
}

export async function synthesizeSpeech(text, outPath, options = {}) {
  try {
    await execFileAsync('python3', [path.join(PYTHON_DIR, 'tts.py'), String(text || ''), outPath], {
      timeout: options.timeoutMs || 180_000,
      maxBuffer: 10 * 1024 * 1024,
      cwd: PYTHON_DIR,
    });
    const stat = await fs.stat(outPath);
    if (!stat.size) throw new Error('tts_empty_audio');
    return outPath;
  } catch (error) {
    throw new Error(`tts_failed: ${String(error?.stderr || error?.message || error).slice(0, 300)}`, {
      cause: error,
    });
  }
}

export async function renderTranslatedVideo({ inputPath, outputPath, srtText, ttsPath, workDir }) {
  const srtFile = path.join(workDir, 'subtitles.srt');
  await fs.writeFile(srtFile, srtText, 'utf8');
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      inputPath,
      '-i',
      ttsPath,
      '-vf',
      "subtitles=subtitles.srt:force_style='FontName=DejaVu Sans,FontSize=16,Outline=1,Shadow=0'",
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '26',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-af',
      'apad',
      '-shortest',
      '-movflags',
      '+faststart',
      outputPath,
    ],
    { timeout: 300_000, maxBuffer: 10 * 1024 * 1024, cwd: workDir }
  );
  const stat = await fs.stat(outputPath);
  if (!stat.size) throw new Error('translated_video_empty');
  return outputPath;
}

export async function analyzeVideoSpeech(ctx, { filePath, channel, workDir, settings, allowTranslate = true }) {
  await fs.mkdir(workDir, { recursive: true });
  const audio = await probeAudio(filePath);
  if (!audio.hasAudio) return { ok: false, reason: 'no_audio', audio };
  if (audio.meanVolumeDb !== null && audio.meanVolumeDb < -55) return { ok: false, reason: 'silent_audio', audio };
  const wavPath = path.join(workDir, 'speech.wav');
  let transcript;
  try {
    await extractWav(filePath, wavPath, Number(settings?.transcribeSeconds) || 40);
    transcript = await transcribeAudio(wavPath);
  } catch (error) {
    return { ok: false, reason: String(error?.message || error).slice(0, 200), audio };
  }
  const minWords = Number(settings?.minWords ?? 20);
  if (countWords(transcript.text) < minWords) return { ok: false, reason: 'no_speech', audio, transcript };
  const russian = isRussianTranscript(transcript);
  let translated = false;
  let segmentsRu = transcript.segments;
  let textRu = transcript.text;
  if (!russian) {
    if (!allowTranslate || settings?.translateEnabled === false) {
      return { ok: false, reason: 'non_russian', audio, transcript };
    }
    try {
      segmentsRu = await translateSegments(ctx, transcript.segments, channel);
      textRu = segmentsRu.map((item) => item.text).join(' ').trim();
    } catch (error) {
      return { ok: false, reason: String(error?.message || error).slice(0, 200), audio, transcript };
    }
    translated = true;
  }
  let finalPath = filePath;
  let subtitlesPath = null;
  if (translated) {
    if (settings?.ttsEnabled === false) return { ok: false, reason: 'tts_disabled', audio, transcript };
    try {
      const ttsPath = path.join(workDir, 'voiceover.wav');
      await synthesizeSpeech(textRu, ttsPath);
      const outputPath = path.join(workDir, 'translated.mp4');
      await renderTranslatedVideo({
        inputPath: filePath,
        outputPath,
        srtText: buildSrt(segmentsRu),
        ttsPath,
        workDir,
      });
      finalPath = outputPath;
      subtitlesPath = path.join(workDir, 'subtitles.srt');
    } catch (error) {
      return { ok: false, reason: String(error?.message || error).slice(0, 200), audio, transcript };
    }
  }
  return {
    ok: true,
    audio,
    transcript,
    language: russian ? 'ru' : transcript.language || 'unknown',
    russian,
    translated,
    segmentsRu,
    textRu,
    finalPath,
    subtitlesPath,
  };
}
