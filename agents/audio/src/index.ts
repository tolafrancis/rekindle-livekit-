// Rekindle audio worker: makes recording.mp3 (128 kbps) for every finished
// recording, next to its video in the recordings bucket.
//
// Migration 0449 marks a recording audio_status = 'pending' when it finishes
// and sends pg_notify('audio_dispatch'). This process LISTENs for that (and
// also polls every minute, in case a notification is missed while it is
// down), claims one recording at a time, runs ffmpeg and uploads the MP3 to
// `<filepath>/recording.mp3`. Because the MP3 lives in the recording's own
// folder, the retention sweep and manual deletes remove it with the video.

import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

const config = {
  databaseUrl: required('DATABASE_URL'),
  s3AccessKey: required('S3_ACCESS_KEY'),
  s3Secret: required('S3_SECRET'),
  s3Bucket: process.env.S3_BUCKET || 'livekit-egress',
  s3Region: process.env.S3_REGION || 'us-east-1',
  s3Endpoint: required('S3_ENDPOINT').replace(/\/+$/, ''),
  publicBase: '',
  bitrate: process.env.AUDIO_BITRATE || '128k',
  maxAttempts: Number(process.env.AUDIO_MAX_ATTEMPTS) || 3,
  ffmpegTimeoutMs: (Number(process.env.AUDIO_FFMPEG_TIMEOUT_MINUTES) || 120) * 60_000,
};
config.publicBase = (process.env.S3_PUBLIC_BASE || `${config.s3Endpoint}/${config.s3Bucket}`).replace(/\/+$/, '');

const s3 = new S3Client({
  region: config.s3Region,
  endpoint: config.s3Endpoint,
  forcePathStyle: true,
  credentials: { accessKeyId: config.s3AccessKey, secretAccessKey: config.s3Secret },
});

const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 3 });

interface Job {
  id: string;
  filepath: string;
  download_url: string | null;
  playback_url: string | null;
  audio_attempts: number;
  started_at: string | null;
  title: string | null;
}

// One recording at a time. A 'processing' row whose claim is older than the
// ffmpeg timeout (the worker died mid-job) is picked up again. A failed try
// goes back to 'pending' with a 2-minute pause before the next attempt.
async function claim(): Promise<Job | null> {
  const { rows } = await pool.query<Job>(
    `update public.livekit_recordings r
        set audio_status = 'processing', audio_claimed_at = now(), audio_attempts = r.audio_attempts + 1
      where r.id = (
        select id from public.livekit_recordings
         where status = 'completed' and filepath is not null
           and (
             (audio_status = 'pending' and (audio_claimed_at is null or audio_claimed_at < now() - interval '2 minutes'))
             or (audio_status = 'processing' and audio_claimed_at < now() - make_interval(mins => $1))
           )
         order by ended_at nulls last
         limit 1
         for update skip locked)
      returning r.id, r.filepath, r.download_url, r.playback_url, r.audio_attempts, r.started_at,
        (select a.title from public.recording_audio_access(r.id, null) a) as title`,
    [Math.ceil(config.ffmpegTimeoutMs / 60_000) + 5],
  );
  return rows[0] ?? null;
}

function runFfmpeg(source: string, out: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      // HLS playlists (webinars, channel broadcasts) fetch their segments over https.
      '-protocol_whitelist', 'file,http,https,tcp,tls,crypto',
      '-i', source,
      '-vn', '-ac', '2', '-codec:a', 'libmp3lame', '-b:a', config.bitrate,
      out,
    ];
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-2000); });
    const timer = setTimeout(() => proc.kill('SIGKILL'), config.ffmpegTimeoutMs);
    proc.on('error', (err) => { clearTimeout(timer); reject(err); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.trim() || 'no output'}`));
    });
  });
}

function fileName(job: Job): string {
  const date = job.started_at ? new Date(job.started_at).toISOString().slice(0, 10) : '';
  const base = [job.title || 'recording', date].filter(Boolean).join('-');
  return `${base.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'recording'}.mp3`;
}

async function processJob(job: Job): Promise<void> {
  const source = job.download_url || job.playback_url;
  const key = `${job.filepath.replace(/^\/+|\/+$/g, '')}/recording.mp3`;
  const dir = await mkdtemp(join(tmpdir(), 'rk-audio-'));
  const out = join(dir, 'recording.mp3');
  try {
    if (!source) throw new Error('recording has no video or playlist URL');
    await runFfmpeg(source, out);
    const { size } = await stat(out);
    await s3.send(new PutObjectCommand({
      Bucket: config.s3Bucket,
      Key: key,
      Body: createReadStream(out),
      ContentLength: size,
      ContentType: 'audio/mpeg',
      ContentDisposition: `attachment; filename="${fileName(job)}"`,
    }));
    const audioUrl = `${config.publicBase}/${key}`;
    const res = await pool.query(
      `update public.livekit_recordings
          set audio_status = 'ready', audio_url = $2, audio_size_bytes = $3, audio_error = null
        where id = $1`,
      [job.id, audioUrl, size],
    );
    if (res.rowCount === 0) {
      // The recording was deleted while we worked: don't leave the MP3 behind.
      await s3.send(new DeleteObjectCommand({ Bucket: config.s3Bucket, Key: key })).catch(() => {});
      console.log(`[audio] ${job.id}: recording deleted meanwhile, MP3 removed`);
      return;
    }
    console.log(`[audio] ${job.id}: ready, ${(size / 1_048_576).toFixed(1)} MB`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const finalTry = job.audio_attempts >= config.maxAttempts;
    console.error(`[audio] ${job.id}: attempt ${job.audio_attempts} failed${finalTry ? ' (giving up)' : ''}: ${message}`);
    await pool.query(
      `update public.livekit_recordings set audio_status = $2, audio_error = $3 where id = $1`,
      [job.id, finalTry ? 'failed' : 'pending', message.slice(0, 1000)],
    ).catch((e) => console.error('[audio] could not record the failure:', e));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

let running = false;
let again = false;

// Drain the queue; a wake-up during a run schedules one more pass.
async function drain(): Promise<void> {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      for (;;) {
        const job = await claim();
        if (!job) break;
        await processJob(job);
      }
    } while (again);
  } catch (err) {
    console.error('[audio] queue error:', err);
  } finally {
    running = false;
  }
}

async function listen(): Promise<void> {
  const client = new pg.Client({ connectionString: config.databaseUrl });
  client.on('notification', () => { void drain(); });
  client.on('error', (err) => {
    console.error('[audio] LISTEN connection lost, reconnecting in 10s:', err.message);
    setTimeout(() => { void listen(); }, 10_000);
  });
  await client.connect();
  await client.query('LISTEN audio_dispatch');
  console.log('[audio] listening on audio_dispatch');
}

await listen();
setInterval(() => { void drain(); }, 60_000);
void drain();
