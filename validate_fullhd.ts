import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';

const tmpDir = os.tmpdir();
const inVideoPath = path.join(tmpDir, 'test-full-video.mp4');
const inAudioPath = path.join(tmpDir, 'test-full-audio.wav');

// Create 29.8s test video
execFileSync('ffmpeg', [
  '-y',
  '-f', 'lavfi',
  '-i', 'testsrc=size=854x480:rate=30:duration=29.8',
  '-c:v', 'libx264',
  inVideoPath
]);

// Create 29.8s test audio
execFileSync('ffmpeg', [
  '-y',
  '-f', 'lavfi',
  '-i', 'anullsrc=r=24000:cl=stereo:d=29.8',
  '-ar', '24000',
  '-ac', '2',
  inAudioPath
]);

const outPath = path.join(tmpDir, 'export-1080x1920-test.mp4');
const videoFilter = 'scale=w=1080:h=1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black,fps=30,format=yuv420p';

execFileSync('ffmpeg', [
  '-y',
  '-fflags', '+genpts',
  '-i', inVideoPath,
  '-i', inAudioPath,
  '-map', '0:v:0',
  '-map', '1:a:0',
  '-c:v', 'libx264',
  '-preset', 'ultrafast',
  '-crf', '17',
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

const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-print_format', 'json', outPath]).toString());
const vStream = probe.streams.find((s: any) => s.codec_type === 'video');
const aStream = probe.streams.find((s: any) => s.codec_type === 'audio');

console.log('=== FULL HD DURATION & FRAME VERIFICATION ===');
console.log(`Video Duration: ${vStream.duration}s | Audio Duration: ${aStream.duration}s`);
console.log(`Video Frames: ${vStream.nb_frames} | FPS: ${vStream.r_frame_rate}`);
console.log(`Resolution: ${vStream.width}x${vStream.height}`);
console.log(`Audio: ${aStream.sample_rate}Hz, ${aStream.channels}ch, ${Math.round(Number(aStream.bit_rate)/1000)}kbps`);
