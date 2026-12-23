# Rekindle audio worker

Makes an MP3 of every finished recording (meetings, webinars, live channel
broadcasts) so leaders, and attendees when the host allows it, can download
the audio as well as the video.

## How it works

1. When a recording finishes, migration `0449`'s trigger sets
   `livekit_recordings.audio_status = 'pending'` and sends
   `pg_notify('audio_dispatch', …)`. Recordings made before 0449 were set to
   pending by the migration, so they get an MP3 too.
2. This process `LISTEN`s on `audio_dispatch` (and polls every minute), claims
   one recording at a time (`FOR UPDATE SKIP LOCKED`), and runs ffmpeg on the
   meeting's `recording.mp4`, or on the HLS playlist for webinars and channel
   broadcasts (they have no MP4).
3. Output: 128 kbps stereo MP3 (about 58 MB per hour), uploaded to
   `<recording folder>/recording.mp3` with a download file name from the
   meeting title and date. The row gets `audio_url`, `audio_size_bytes` and
   `audio_status = 'ready'`.
4. A failure is retried twice (2 minutes apart), then `audio_status = 'failed'`
   with the reason in `audio_error`. A leader can press **Try again** in the
   app (livekit-egress `retry-audio`), which queues it again.
5. Nothing to clean up: the MP3 is in the recording's own folder, so the
   retention sweep and manual deletes remove it with the video.

## Deploy (on the VPS, next to the caption agent)

```bash
sudo apt install -y ffmpeg
cd agents/audio
cp .env.example .env   # DATABASE_URL from agents/captions/.env; S3_* from the Supabase secrets
npm install
npm run build
pm2 start ecosystem.config.cjs
pm2 save
pm2 logs rekindle-audio-worker   # "[audio] listening on audio_dispatch", then one line per recording
```

Apply migration `0449` before starting it.
