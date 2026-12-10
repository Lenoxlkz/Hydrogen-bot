import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yts from 'yt-search';
import { Innertube, ClientType } from 'youtubei.js';

const execFileAsync = promisify(execFile);

const ALLOWED_YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const ALLOWED_THUMB_SUFFIXES = ['.ytimg.com', '.ggpht.com', '.googleusercontent.com'];
const VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

const MAX_VIDEO_SECONDS = Math.max(60, Number(process.env.YT_MAX_VIDEO_SECONDS) || 900); // 15 min
const MAX_AUDIO_SECONDS = Math.max(60, Number(process.env.YT_MAX_AUDIO_SECONDS) || 1500); // 25 min
const MAX_MEDIA_MB = Math.max(10, Math.min(95, Number(process.env.YT_MAX_MEDIA_MB) || 55));
const MAX_MEDIA_BYTES = MAX_MEDIA_MB * 1024 * 1024;

export interface YouTubeSearchItem {
  videoId: string;
  url: string;
  title: string;
  author: string;
  durationSeconds: number;
  timestamp: string;
  views: number;
  thumbnailUrl: string;
}

export interface DownloadedVideoMedia {
  kind: 'video';
  meta: YouTubeSearchItem;
  buffer: Buffer;
  mimetype: 'video/mp4';
  seconds: number;
  width: number;
  height: number;
  jpegThumbnail?: Buffer;
  engine: 'yt-dlp' | 'innertube';
}

export interface DownloadedVoiceMedia {
  kind: 'voice';
  meta: YouTubeSearchItem;
  buffer: Buffer;
  mimetype: 'audio/ogg; codecs=opus';
  ptt: true;
  seconds: number;
  waveform?: Uint8Array;
  engine: 'yt-dlp' | 'innertube';
}

export interface MediaCapabilities {
  ffmpeg: boolean;
  ffprobe: boolean;
  ytDlp: boolean;
}

let cachedCaps: { at: number; caps: MediaCapabilities } | null = null;

async function checkBinary(cmd: string, arg: string = '-version'): Promise<boolean> {
  try {
    await execFileAsync(cmd, [arg], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export async function getMediaCapabilities(): Promise<MediaCapabilities> {
  if (cachedCaps && Date.now() - cachedCaps.at < 30_000) {
    return cachedCaps.caps;
  }
  const ytDlpBin = getYtDlpBinary();
  const [ffmpeg, ffprobe, ytDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(ytDlpBin, '--version'),
  ]);
  const caps = { ffmpeg, ffprobe, ytDlp };
  cachedCaps = { at: Date.now(), caps };
  return caps;
}

function getYtDlpBinary(): string {
  const configured = process.env.YT_DLP_PATH?.trim();
  if (configured && !/[;&|`$<>]/.test(configured)) {
    return configured;
  }
  return 'yt-dlp';
}

function getValidatedCookiesPath(): string | null {
  const raw = process.env.YT_COOKIES_PATH?.trim();
  if (!raw) return null;
  const resolved = path.resolve(process.cwd(), raw);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    return resolved;
  }
  return null;
}

/**
 * Extracts and strictly validates an 11-character YouTube video ID from a YouTube URL.
 * Rejects non-YouTube URLs to prevent SSRF.
 */
export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_YT_HOSTS.has(host)) {
      throw new Error('Solo se permiten enlaces oficiales de YouTube (youtube.com o youtu.be).');
    }

    let id: string | null = null;
    if (host.includes('youtu.be')) {
      const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
      id = seg;
    } else {
      const vParam = parsed.searchParams.get('v');
      if (vParam) {
        id = vParam;
      } else {
        const parts = parsed.pathname.split('/').filter(Boolean);
        // Handle /shorts/<id>, /live/<id>, /embed/<id>
        if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
          id = parts[1];
        }
      }
    }

    if (!id || !VIDEO_ID_REGEX.test(id)) {
      throw new Error('No se encontró un ID de video válido en el enlace de YouTube.');
    }
    return id;
  }

  return null;
}

function formatDurationClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export async function searchYouTube(query: string, limit: number = 5): Promise<YouTubeSearchItem[]> {
  const clean = query.trim();
  if (!clean) {
    throw new Error('Escribe el nombre del video o canción que deseas buscar.');
  }
  if (clean.length > 200) {
    throw new Error('La búsqueda es demasiado larga (máximo 200 caracteres).');
  }

  const res = await yts(clean);
  const videos = (res?.videos || [])
    .filter((v: { videoId?: string; liveNow?: boolean }) => Boolean(v.videoId) && !v.liveNow)
    .slice(0, limit);

  return videos.map((v: any) => ({
    videoId: v.videoId,
    url: `https://www.youtube.com/watch?v=${v.videoId}`,
    title: v.title || 'Video de YouTube',
    author: v.author?.name || 'YouTube',
    durationSeconds: Number(v.seconds || v.duration?.seconds || 0),
    timestamp: v.timestamp || v.duration?.timestamp || formatDurationClock(Number(v.seconds || 0)),
    views: Number(v.views || 0),
    thumbnailUrl: v.thumbnail || v.image || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
  }));
}

export async function resolveYouTubeTarget(queryOrUrl: string): Promise<YouTubeSearchItem> {
  const trimmed = queryOrUrl.trim();
  if (!trimmed) {
    throw new Error('Debes indicar un enlace de YouTube o un término de búsqueda.');
  }

  const directId = extractYouTubeVideoId(trimmed);
  if (directId) {
    const canonicalUrl = `https://www.youtube.com/watch?v=${directId}`;
    try {
      const meta = await yts({ videoId: directId });
      if (meta && meta.videoId) {
        return {
          videoId: meta.videoId,
          url: canonicalUrl,
          title: meta.title || 'Video de YouTube',
          author: meta.author?.name || 'YouTube',
          durationSeconds: Number(meta.seconds || meta.duration?.seconds || 0),
          timestamp: meta.timestamp || formatDurationClock(Number(meta.seconds || 0)),
          views: Number(meta.views || 0),
          thumbnailUrl:
            meta.thumbnail || meta.image || `https://i.ytimg.com/vi/${directId}/hqdefault.jpg`,
        };
      }
    } catch {
      // Fall back to minimal metadata if yts videoId lookup is rate-limited
    }

    return {
      videoId: directId,
      url: canonicalUrl,
      title: `YouTube (${directId})`,
      author: 'YouTube',
      durationSeconds: 0,
      timestamp: '0:00',
      views: 0,
      thumbnailUrl: `https://i.ytimg.com/vi/${directId}/hqdefault.jpg`,
    };
  }

  const results = await searchYouTube(trimmed, 1);
  if (results.length === 0) {
    throw new Error(`No encontré resultados en YouTube para "${trimmed}".`);
  }
  return results[0];
}

async function fetchSafeThumbnail(url?: string): Promise<Buffer | undefined> {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return undefined;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_THUMB_SUFFIXES.some((s) => host.endsWith(s))) return undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(parsed.toString(), { signal: controller.signal });
      if (!res.ok) return undefined;
      const arr = await res.arrayBuffer();
      const buf = Buffer.from(arr);
      return buf.length > 0 && buf.length < 2 * 1024 * 1024 ? buf : undefined;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return undefined;
  }
}

async function probeMediaInfo(filePath: string): Promise<{
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
}> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 10_000 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');
    const duration = Number(parsed?.format?.duration || vStream?.duration || aStream?.duration || 0);
    return {
      durationSeconds: Number.isFinite(duration) ? Math.max(1, Math.round(duration)) : 0,
      width: Number(vStream?.width || 0),
      height: Number(vStream?.height || 0),
      videoCodec: String(vStream?.codec_name || '').toLowerCase(),
      audioCodec: String(aStream?.codec_name || '').toLowerCase(),
    };
  } catch {
    return {
      durationSeconds: 0,
      width: 0,
      height: 0,
      videoCodec: '',
      audioCodec: '',
    };
  }
}

async function computeAudioWaveform(audioFilePath: string): Promise<Uint8Array | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'ffmpeg',
      ['-i', audioFilePath, '-ac', '1', '-ar', '2000', '-f', 's16le', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 15_000 }
    );
    const totalSamples = Math.floor(stdout.length / 2);
    if (totalSamples < 64) return undefined;

    const samplesCount = 64;
    const blockSize = Math.max(1, Math.floor(totalSamples / samplesCount));
    const filtered: number[] = [];
    for (let i = 0; i < samplesCount; i++) {
      const start = i * blockSize;
      let sum = 0;
      let count = 0;
      for (let j = 0; j < blockSize && start + j < totalSamples; j++) {
        sum += Math.abs(stdout.readInt16LE((start + j) * 2));
        count++;
      }
      filtered.push(count > 0 ? sum / count : 0);
    }

    const maxPeak = Math.max(...filtered, 1);
    return new Uint8Array(filtered.map((n) => Math.min(100, Math.max(2, Math.round((n / maxPeak) * 100)))));
  } catch {
    return undefined;
  }
}

async function extractVideoFrameJpeg(mp4Path: string, thumbPath: string): Promise<Buffer | undefined> {
  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-ss', '1', '-i', mp4Path, '-vframes', '1', '-vf', 'scale=320:-1', '-q:v', '6', thumbPath],
      { timeout: 10_000 }
    );
    if (fs.existsSync(thumbPath)) {
      return fs.readFileSync(thumbPath);
    }
  } catch {
    // Ignore frame extraction failure
  }
  return undefined;
}

async function downloadStreamToFile(url: string, outPath: string, maxBytes: number): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      },
    });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} descargando stream de medios`);
    }

    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > maxBytes) {
      throw new Error(
        `El archivo supera el límite permitido para WhatsApp (${MAX_MEDIA_MB} MB).`
      );
    }

    const writer = fs.createWriteStream(outPath);
    let total = 0;
    const reader = res.body.getReader();

    await new Promise<void>((resolve, reject) => {
      writer.on('error', reject);
      writer.on('finish', resolve);

      (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              writer.end();
              break;
            }
            if (value) {
              total += value.byteLength;
              if (total > maxBytes) {
                writer.destroy();
                reader.cancel().catch(() => {});
                reject(
                  new Error(
                    `El archivo supera el límite máximo configurado (${MAX_MEDIA_MB} MB).`
                  )
                );
                return;
              }
              if (!writer.write(Buffer.from(value))) {
                await new Promise<void>((r) => writer.once('drain', r));
              }
            }
          }
        } catch (err) {
          writer.destroy();
          reject(err);
        }
      })();
    });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveInnertubeInfo(videoId: string): Promise<{
  yt: Innertube;
  info: any;
}> {
  const clients: ClientType[] = [
    ClientType.ANDROID,
    ClientType.IOS,
    ClientType.TV,
    ClientType.WEB,
  ];
  let lastError = 'No se pudo obtener información del video en YouTube.';

  for (const clientType of clients) {
    try {
      const yt = await Innertube.create({
        client_type: clientType,
        generate_session_locally: true,
      });
      const info = await yt.getBasicInfo(videoId);
      const status = info.playability_status?.status;
      if (status && status !== 'OK') {
        lastError = info.playability_status?.reason || `YouTube devolvió estado: ${status}`;
        continue;
      }
      if (info.streaming_data?.formats?.length || info.streaming_data?.adaptive_formats?.length) {
        return { yt, info };
      }
    } catch (err: any) {
      lastError = err?.message || lastError;
    }
  }

  throw new Error(lastError);
}

async function runYtDlpDownload(
  videoUrl: string,
  jobDir: string,
  mode: 'video' | 'audio'
): Promise<string> {
  const bin = getYtDlpBinary();
  const cookiesPath = getValidatedCookiesPath();
  const outputTemplate = path.join(jobDir, 'source.%(ext)s');

  const args: string[] = [
    '--no-playlist',
    '--no-warnings',
    '--restrict-filenames',
    '--max-filesize',
    `${MAX_MEDIA_MB}M`,
    '-o',
    outputTemplate,
  ];

  if (cookiesPath) {
    args.push('--cookies', cookiesPath);
  }

  if (mode === 'video') {
    args.push(
      '-f',
      'bestvideo[vcodec^=avc1][height<=720][ext=mp4]+bestaudio[acodec^=mp4a]/best[vcodec^=avc1][height<=720][ext=mp4]/best[height<=480][ext=mp4]/best[height<=720]',
      '--merge-output-format',
      'mp4'
    );
  } else {
    args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best');
  }

  args.push('--', videoUrl);

  await execFileAsync(bin, args, { timeout: 110_000, maxBuffer: 4 * 1024 * 1024 });

  const files = fs
    .readdirSync(jobDir)
    .filter((f) => f.startsWith('source.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (files.length === 0) {
    throw new Error('yt-dlp terminó sin generar archivo descargado.');
  }
  return path.join(jobDir, files[0]);
}

function buildFriendlyDownloadError(rawMessage: string, caps: MediaCapabilities): string {
  const msg = rawMessage || 'Error descargando medio de YouTube.';
  if (msg.includes('Sign in to confirm') || msg.includes('LOGIN_REQUIRED') || msg.includes('bot')) {
    if (!caps.ytDlp) {
      return (
        'YouTube bloqueó la petición desde esta IP como verificación anti-bot. ' +
        'Ejecutándolo desde tu teléfono en Termux (IP móvil/residencial) o instalando "yt-dlp" (`pkg install yt-dlp`) y/o configurando `YT_COOKIES_PATH` se resuelve.'
      );
    }
    return (
      'YouTube solicitó verificación anti-bot para esta IP. Si estás en un servidor cloud, configura `YT_COOKIES_PATH` en `.env` o ejecútalo desde tu móvil en Termux.'
    );
  }
  return msg;
}

/**
 * Downloads a YouTube video and ensures H.264 + AAC MP4 output with faststart
 * so Baileys sends it strictly as a native inline WhatsApp video (never as a document).
 */
export async function downloadYouTubeVideo(queryOrUrl: string): Promise<DownloadedVideoMedia> {
  const caps = await getMediaCapabilities();
  const meta = await resolveYouTubeTarget(queryOrUrl);

  if (meta.durationSeconds > MAX_VIDEO_SECONDS) {
    throw new Error(
      `El video "${meta.title}" dura ${meta.timestamp} y supera el límite de ${Math.round(
        MAX_VIDEO_SECONDS / 60
      )} minutos para enviarlo como video nativo en WhatsApp.`
    );
  }

  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-ytv-'));
  try {
    let sourcePath = '';
    let engine: 'yt-dlp' | 'innertube' = 'innertube';

    if (caps.ytDlp) {
      try {
        sourcePath = await runYtDlpDownload(meta.url, jobDir, 'video');
        engine = 'yt-dlp';
      } catch (ytDlpErr: any) {
        // Fallback to Innertube if yt-dlp fails for transient reason
        try {
          sourcePath = await downloadVideoWithInnertube(meta.videoId, jobDir, caps.ffmpeg);
          engine = 'innertube';
        } catch {
          throw new Error(buildFriendlyDownloadError(ytDlpErr?.message, caps));
        }
      }
    } else {
      try {
        sourcePath = await downloadVideoWithInnertube(meta.videoId, jobDir, caps.ffmpeg);
        engine = 'innertube';
      } catch (innerErr: any) {
        throw new Error(buildFriendlyDownloadError(innerErr?.message, caps));
      }
    }

    const finalMp4Path = path.join(jobDir, 'whatsapp-native.mp4');
    if (caps.ffmpeg) {
      const probe = await probeMediaInfo(sourcePath);
      const isAlreadyWhatsAppSafe =
        sourcePath.toLowerCase().endsWith('.mp4') &&
        probe.videoCodec === 'h264' &&
        (probe.audioCodec === 'aac' || probe.audioCodec === '');

      if (isAlreadyWhatsAppSafe) {
        await execFileAsync(
          'ffmpeg',
          ['-y', '-i', sourcePath, '-c', 'copy', '-movflags', '+faststart', finalMp4Path],
          { timeout: 45_000 }
        );
      } else {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-i',
            sourcePath,
            '-vf',
            'scale=trunc(iw/2)*2:trunc(ih/2)*2',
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
            '128k',
            '-movflags',
            '+faststart',
            finalMp4Path,
          ],
          { timeout: 110_000 }
        );
      }
    } else {
      fs.copyFileSync(sourcePath, finalMp4Path);
    }

    const stats = fs.statSync(finalMp4Path);
    if (stats.size > MAX_MEDIA_BYTES) {
      throw new Error(
        `El video procesado pesa ${(stats.size / 1024 / 1024).toFixed(
          1
        )} MB y supera el límite configurado (${MAX_MEDIA_MB} MB).`
      );
    }

    const finalProbe = caps.ffprobe ? await probeMediaInfo(finalMp4Path) : null;
    const thumbPath = path.join(jobDir, 'thumb.jpg');
    const jpegThumbnail =
      (caps.ffmpeg ? await extractVideoFrameJpeg(finalMp4Path, thumbPath) : undefined) ||
      (await fetchSafeThumbnail(meta.thumbnailUrl));

    return {
      kind: 'video',
      meta,
      buffer: fs.readFileSync(finalMp4Path),
      mimetype: 'video/mp4',
      seconds: finalProbe?.durationSeconds || meta.durationSeconds || 1,
      width: finalProbe?.width || 640,
      height: finalProbe?.height || 360,
      jpegThumbnail,
      engine,
    };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

async function downloadVideoWithInnertube(
  videoId: string,
  jobDir: string,
  hasFfmpeg: boolean
): Promise<string> {
  const { yt, info } = await resolveInnertubeInfo(videoId);

  const basicDur = Number(info.basic_info?.duration || 0);
  if (basicDur > MAX_VIDEO_SECONDS) {
    throw new Error(
      `El video supera el límite de ${Math.round(MAX_VIDEO_SECONDS / 60)} minutos.`
    );
  }

  // Prefer progressive H.264 + AAC format first
  const combinedFormats: any[] = info.streaming_data?.formats || [];
  const adaptiveFormats: any[] = info.streaming_data?.adaptive_formats || [];

  const mp4Combined =
    combinedFormats.find((f) => String(f.mime_type || '').includes('video/mp4')) ||
    combinedFormats[0];

  // Look for adaptive H.264 <= 720p + M4A audio if ffmpeg can mux quickly
  const adaptiveVideo = adaptiveFormats
    .filter(
      (f) =>
        f.has_video &&
        !f.has_audio &&
        String(f.mime_type || '').includes('video/mp4') &&
        String(f.mime_type || '').includes('avc1') &&
        Number(f.height || 0) <= 720
    )
    .sort((a, b) => Number(b.height || 0) - Number(a.height || 0))[0];

  const adaptiveAudio = adaptiveFormats
    .filter((f) => !f.has_video && f.has_audio && String(f.mime_type || '').includes('audio/mp4'))
    .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0))[0];

  if (hasFfmpeg && adaptiveVideo && adaptiveAudio) {
    const vUrl = adaptiveVideo.decipher
      ? await adaptiveVideo.decipher(yt.session.player)
      : adaptiveVideo.url;
    const aUrl = adaptiveAudio.decipher
      ? await adaptiveAudio.decipher(yt.session.player)
      : adaptiveAudio.url;

    if (vUrl && aUrl) {
      const vPath = path.join(jobDir, 'v.mp4');
      const aPath = path.join(jobDir, 'a.m4a');
      const muxPath = path.join(jobDir, 'mux.mp4');
      await Promise.all([
        downloadStreamToFile(vUrl, vPath, MAX_MEDIA_BYTES),
        downloadStreamToFile(aUrl, aPath, MAX_MEDIA_BYTES),
      ]);
      await execFileAsync(
        'ffmpeg',
        ['-y', '-i', vPath, '-i', aPath, '-c', 'copy', '-movflags', '+faststart', muxPath],
        { timeout: 60_000 }
      );
      return muxPath;
    }
  }

  if (mp4Combined) {
    const url = mp4Combined.decipher
      ? await mp4Combined.decipher(yt.session.player)
      : mp4Combined.url;
    if (url) {
      const out = path.join(jobDir, 'combined.mp4');
      await downloadStreamToFile(url, out, MAX_MEDIA_BYTES);
      return out;
    }
  }

  throw new Error('No se encontró un flujo de video MP4 compatible en YouTube.');
}

/**
 * Downloads YouTube audio and converts it to OGG/Opus PTT voice note with
 * exact duration & 64-sample waveform so WhatsApp always renders a real Voice Note (never an MP3 file).
 */
export async function downloadYouTubeVoiceNote(queryOrUrl: string): Promise<DownloadedVoiceMedia> {
  const caps = await getMediaCapabilities();
  if (!caps.ffmpeg) {
    throw new Error(
      'Falta "ffmpeg" en el sistema para convertir el audio a Nota de Voz OGG/Opus. Instálalo en Termux con: pkg install -y ffmpeg'
    );
  }

  const meta = await resolveYouTubeTarget(queryOrUrl);
  if (meta.durationSeconds > MAX_AUDIO_SECONDS) {
    throw new Error(
      `El audio "${meta.title}" dura ${meta.timestamp} y supera el límite de ${Math.round(
        MAX_AUDIO_SECONDS / 60
      )} minutos para enviarlo como Nota de Voz.`
    );
  }

  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-yta-'));
  try {
    let sourcePath = '';
    let engine: 'yt-dlp' | 'innertube' = 'innertube';

    if (caps.ytDlp) {
      try {
        sourcePath = await runYtDlpDownload(meta.url, jobDir, 'audio');
        engine = 'yt-dlp';
      } catch (ytDlpErr: any) {
        try {
          sourcePath = await downloadAudioWithInnertube(meta.videoId, jobDir);
          engine = 'innertube';
        } catch {
          throw new Error(buildFriendlyDownloadError(ytDlpErr?.message, caps));
        }
      }
    } else {
      try {
        sourcePath = await downloadAudioWithInnertube(meta.videoId, jobDir);
        engine = 'innertube';
      } catch (innerErr: any) {
        throw new Error(buildFriendlyDownloadError(innerErr?.message, caps));
      }
    }

    const oggPath = path.join(jobDir, 'voice-note.ogg');
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        sourcePath,
        '-vn',
        '-c:a',
        'libopus',
        '-b:a',
        '48k',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-application',
        'audio',
        oggPath,
      ],
      { timeout: 90_000 }
    );

    const stats = fs.statSync(oggPath);
    if (stats.size > MAX_MEDIA_BYTES) {
      throw new Error(
        `La nota de voz supera el límite máximo configurado (${MAX_MEDIA_MB} MB).`
      );
    }

    const [probe, waveform] = await Promise.all([
      caps.ffprobe ? probeMediaInfo(oggPath) : Promise.resolve(null),
      computeAudioWaveform(oggPath),
    ]);

    return {
      kind: 'voice',
      meta,
      buffer: fs.readFileSync(oggPath),
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true,
      seconds: probe?.durationSeconds || meta.durationSeconds || 1,
      waveform,
      engine,
    };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

async function downloadAudioWithInnertube(videoId: string, jobDir: string): Promise<string> {
  const { yt, info } = await resolveInnertubeInfo(videoId);
  const basicDur = Number(info.basic_info?.duration || 0);
  if (basicDur > MAX_AUDIO_SECONDS) {
    throw new Error(
      `El audio supera el límite de ${Math.round(MAX_AUDIO_SECONDS / 60)} minutos.`
    );
  }

  const fmt =
    info.chooseFormat({ type: 'audio', quality: 'best', format: 'mp4' }) ||
    info.chooseFormat({ type: 'audio', quality: 'best' });

  if (!fmt) {
    throw new Error('No se encontró flujo de audio disponible en YouTube.');
  }

  const url = fmt.decipher ? await fmt.decipher(yt.session.player) : fmt.url;
  if (!url) {
    throw new Error('No se pudo obtener la URL del flujo de audio de YouTube.');
  }

  const outPath = path.join(jobDir, 'audio-source.bin');
  await downloadStreamToFile(url, outPath, MAX_MEDIA_BYTES);
  return outPath;
}
