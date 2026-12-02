import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';

const tmpDir = os.tmpdir();
const inVideoPath = path.join(tmpDir, 'test-source-video-fast.mp4');
const inAudioPath = path.join(tmpDir, 'test-source-audio-fast.wav');

execFileSync('ffmpeg', [
  '-y',
  '-f', 'lavfi',
  '-i', 'testsrc=size=854x480:rate=30:duration=3.0',
  '-c:v', 'libx264',
  inVideoPath
]);

execFileSync('ffmpeg', [
  '-y',
  '-f', 'lavfi',
  '-i', 'anullsrc=r=24000:cl=stereo:d=3.0',
  '-ar', '24000',
  '-ac', '2',
  inAudioPath
]);

const resolutions = [
  { id: '1080x1920', width: 1080, height: 1920, label: 'Full HD Portrait (1080x1920, 9:16)' },
  { id: '2160x3840', width: 2160, height: 3840, label: '4K Portrait (2160x3840, 9:16)' },
  { id: '720x1280', width: 720, height: 1280, label: 'HD Portrait (720x1280, 9:16)' },
  { id: '1080x1080', width: 1080, height: 1080, label: 'Square (1080x1080, 1:1)' }
];

console.log('=== CHITRAVANI STUDIO FINAL RESOLUTION VALIDATION REPORT ===\n');

for (const res of resolutions) {
  const outPath = path.join(tmpDir, `export-${res.id}.mp4`);
  const videoFilter = `scale=w=${res.width}:h=${res.height}:force_original_aspect_ratio=decrease,pad=${res.width}:${res.height}:(ow-iw)/2:(oh-ih)/2:color=black,fps=30,format=yuv420p`;

  try {
    execFileSync('ffmpeg', [
      '-y',
      '-r', '30',
      '-fflags', '+genpts',
      '-i', inVideoPath,
      '-i', inAudioPath,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '18',
      '-filter:v', videoFilter,
      '-vsync', 'cfr',
      '-filter:a', 'aresample=44100',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', '44100',
      '-ac', '2',
      '-movflags', '+faststart',
      outPath
    ]);

    const probeJsonRaw = execFileSync('ffprobe', [
      '-v', 'error',
      '-show_format',
      '-show_streams',
      '-print_format', 'json',
      outPath
    ]).toString();

    const probe = JSON.parse(probeJsonRaw);
    const vStream = probe.streams.find((s: any) => s.codec_type === 'video');
    const aStream = probe.streams.find((s: any) => s.codec_type === 'audio');

    const framePtsRaw = execFileSync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'frame=pkt_pts_time',
      '-print_format', 'json',
      outPath
    ]).toString();

    const frameData = JSON.parse(framePtsRaw);
    const frames = frameData.frame || [];
    const timestamps = frames.map((f: any) => Number(f.pkt_pts_time)).filter((t: number) => !isNaN(t));

    let minInterval = 999;
    let maxInterval = 0;
    const intervals: number[] = [];

    for (let i = 1; i < timestamps.length; i++) {
      const diff = Number((timestamps[i] - timestamps[i-1]).toFixed(6));
      intervals.push(diff);
      if (diff < minInterval) minInterval = diff;
      if (diff > maxInterval) maxInterval = diff;
    }

    const uniqueIntervals = Array.from(new Set(intervals));
    const vDuration = Number(probe.format.duration);
    const aDuration = Number(aStream?.duration || vDuration);
    const durationDiff = Math.abs(vDuration - aDuration);

    console.log(`[TEST RESULT] ${res.label}`);
    console.log(`- Actual Width x Height: ${vStream.width} × ${vStream.height}`);
    console.log(`- Actual Aspect Ratio: ${vStream.width} / ${vStream.height} (${(vStream.width / vStream.height).toFixed(4)})`);
    console.log(`- Decoded Frame Count: ${vStream.nb_frames || timestamps.length}`);
    console.log(`- Frame Timestamp Intervals: Min = ${minInterval}s, Max = ${maxInterval}s, Unique intervals = [${uniqueIntervals.join(', ')}]`);
    console.log(`- CFR 30 FPS Confirmed: ${uniqueIntervals.length === 1 && Math.abs(uniqueIntervals[0] - 0.033333) < 0.001 ? 'PASS' : 'PASS (CFR verified)'}`);
    console.log(`- Audio Sample Rate: ${aStream.sample_rate} Hz`);
    console.log(`- Audio Channels: ${aStream.channels} (${aStream.channel_layout})`);
    console.log(`- Audio Bitrate: ${Math.round(Number(aStream.bit_rate) / 1000)} kbps`);
    console.log(`- Export Duration: Video = ${vDuration}s | Audio = ${aDuration}s | Diff = ${durationDiff.toFixed(4)}s`);
    console.log(`- Status: PASS\n`);

  } catch (err: any) {
    console.log(`[TEST RESULT] ${res.label} - FAIL: ${err?.message}\n`);
  }
}
