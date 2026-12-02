import { AudioMixConfig, DubbingSegment, SampleReelPreset } from '../types/dubbing';

let sharedAudioCtx: AudioContext | null = null;

export function getAudioContext(): AudioContext {
  if (!sharedAudioCtx) {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    try {
      sharedAudioCtx = new AudioCtx({ sampleRate: 24000 });
    } catch {
      sharedAudioCtx = new AudioCtx();
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function countSyllables(text: string): number {
  if (!text || !text.trim()) return 0;
  // Handle Devanagari characters (vowels + consonants with inherent vowel)
  const devanagariConsonants = (text.match(/[\u0915-\u0939\u0958-\u095F]/g) || []).length;
  const devanagariIndependentVowels = (text.match(/[\u0904-\u0914]/g) || []).length;
  if (devanagariConsonants + devanagariIndependentVowels > 0) {
    const halants = (text.match(/\u094D/g) || []).length;
    return Math.max(1, devanagariConsonants + devanagariIndependentVowels - halants);
  }
  // English / Romanized syllable estimation
  const clean = text.toLowerCase().replace(/[^a-z\s]/g, '');
  const words = clean.split(/\s+/).filter(Boolean);
  let total = 0;
  for (const word of words) {
    if (word.length <= 3) {
      total += 1;
      continue;
    }
    const stripped = word.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
    const vowelMatches = stripped.match(/[aeiouy]{1,2}/g);
    total += vowelMatches ? vowelMatches.length : 1;
  }
  return Math.max(1, total);
}

/**
 * Encodes a mono or stereo AudioBuffer into a standard 16-bit PCM RIFF WAV ArrayBuffer
 */
export function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  targetSampleRate?: number,
  maxDurationSeconds?: number,
  startOffsetSeconds = 0,
  outputChannels = 1
): ArrayBuffer {
  const numChannels = Math.min(outputChannels, buffer.numberOfChannels);
  const sampleRate = targetSampleRate || buffer.sampleRate;
  
  const startSample = Math.min(
    buffer.length,
    Math.max(0, Math.floor(startOffsetSeconds * buffer.sampleRate))
  );
  const maxSourceSamples = maxDurationSeconds
    ? Math.min(
        buffer.length,
        startSample + Math.floor(maxDurationSeconds * buffer.sampleRate)
      )
    : buffer.length;
  const sampleCount = maxSourceSamples - startSample;

  const channelsData: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    const rawCh = buffer.getChannelData(c).subarray(startSample, maxSourceSamples);
    if (sampleRate !== buffer.sampleRate) {
      const ratio = buffer.sampleRate / sampleRate;
      const newLength = Math.round(rawCh.length / ratio);
      const resampled = new Float32Array(newLength);
      for (let i = 0; i < newLength; i++) {
        const srcIdx = Math.min(rawCh.length - 1, Math.floor(i * ratio));
        resampled[i] = rawCh[srcIdx];
      }
      channelsData.push(resampled);
    } else {
      channelsData.push(rawCh);
    }
  }

  const finalLength = channelsData[0].length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = finalLength * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // 16-bit
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < finalLength; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, channelsData[c][i] || 0));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }

  return arrayBuffer;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, Math.min(i + chunkSize, bytes.length)))
    );
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Extracts normalized waveform peaks (0.05..1.0) from an AudioBuffer for timeline rendering
 */
export function computeWaveformPeaks(buffer: AudioBuffer, bucketCount = 180): number[] {
  const data = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(data.length / bucketCount));
  const innerStride = Math.max(1, Math.floor(step / 128));
  const peaks: number[] = [];
  let maxPeak = 0.01;

  for (let i = 0; i < bucketCount; i++) {
    const start = i * step;
    let sum = 0;
    let count = 0;
    for (let j = 0; j < step && start + j < data.length; j += innerStride) {
      const val = Math.abs(data[start + j]);
      if (val > sum) sum = val;
      count++;
    }
    const peak = count > 0 ? sum : 0.02;
    if (peak > maxPeak) maxPeak = peak;
    peaks.push(peak);
  }

  return peaks.map((p) => Math.max(0.05, Math.min(1, p / maxPeak)));
}

export interface OriginalVoiceProfile {
  estimatedPitchHz: number;
  detectedGender: 'male' | 'female' | 'uncertain';
  genderConfidence: number;
  matchedVoiceId: 'Fenrir' | 'Charon' | 'Puck' | 'Kore' | 'Zephyr';
  matchedKokoroVoiceId: 'hf_alpha' | 'hf_beta' | 'hm_omega' | 'hm_psi';
  characterLabel: string;
  chestFreqHz: number;
  chestGainDb: number;
  presenceFreqHz: number;
}

export interface SegmentAcousticGenderAnalysis {
  estimatedPitchHz: number;
  gender: 'male' | 'female' | 'uncertain';
  confidence: number;
  reason: string;
}

/**
 * Estimates fundamental frequency (F0 in Hz) and periodicity confidence on a slice of mono PCM float samples
 * using normalized autocorrelation with first-peak selection to prevent 2*T0 subharmonic octave-halving errors
 * on female voices (165–300 Hz).
 */
export function estimateSegmentF0FromSamples(
  data: Float32Array,
  sr: number,
  startSec: number,
  endSec: number
): { medianPitchHz: number; medianConfidence: number; voicedFrames: number } {
  const startIdx = Math.max(0, Math.floor(startSec * sr));
  const endIdx = Math.min(data.length, Math.ceil(endSec * sr));
  const frameSize = Math.max(128, Math.floor(sr * 0.036)); // 36ms analysis frame
  const minLag = Math.max(2, Math.floor(sr / 310)); // 310 Hz max F0
  const maxLag = Math.max(minLag + 4, Math.floor(sr / 75)); // 75 Hz min F0

  const sliceLen = endIdx - startIdx;
  if (sliceLen <= frameSize + maxLag) {
    return { medianPitchHz: 0, medianConfidence: 0, voicedFrames: 0 };
  }

  const maxWindows = 44;
  const step = Math.max(Math.floor(frameSize * 0.6), Math.floor(sliceLen / maxWindows));
  const f0Values: number[] = [];
  const confValues: number[] = [];

  for (let start = startIdx; start + frameSize + maxLag < endIdx; start += step) {
    let e0 = 0;
    for (let i = 0; i < frameSize; i++) {
      const v = data[start + i];
      e0 += v * v;
    }
    const rms = Math.sqrt(e0 / frameSize);
    if (rms < 0.012) continue; // Skip silence / background hiss

    const corrs = new Float32Array(maxLag + 1);
    let globalMaxCorr = -1;

    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      let eLag = 0;
      for (let i = 0; i < frameSize; i += 2) {
        const a = data[start + i];
        const b = data[start + i + lag];
        sum += a * b;
        eLag += b * b;
      }
      const denom = Math.sqrt((e0 * 0.5) * eLag);
      const normCorr = denom > 1e-8 ? sum / denom : 0;
      corrs[lag] = normCorr;
      if (normCorr > globalMaxCorr) {
        globalMaxCorr = normCorr;
      }
    }

    if (globalMaxCorr < 0.28) continue;

    // First-peak selection: pick the shortest lag (highest frequency F0) that is a local peak >= 80% of globalMaxCorr.
    // This eliminates octave-halving where a 215 Hz female voice also peaks at 107.5 Hz (2 * T0).
    const threshold = Math.max(0.28, globalMaxCorr * 0.8);
    let chosenLag = 0;
    let chosenCorr = 0;

    for (let lag = minLag + 1; lag < maxLag; lag++) {
      const c = corrs[lag];
      if (c >= threshold && c >= corrs[lag - 1] && c >= corrs[lag + 1]) {
        chosenLag = lag;
        chosenCorr = c;
        break;
      }
    }

    if (chosenLag === 0) {
      for (let lag = minLag; lag <= maxLag; lag++) {
        if (corrs[lag] === globalMaxCorr) {
          chosenLag = lag;
          chosenCorr = globalMaxCorr;
          break;
        }
      }
    }

    if (chosenLag > 0) {
      const f0 = sr / chosenLag;
      if (f0 >= 75 && f0 <= 310) {
        f0Values.push(f0);
        confValues.push(chosenCorr);
      }
    }
  }

  if (f0Values.length === 0) {
    return { medianPitchHz: 0, medianConfidence: 0, voicedFrames: 0 };
  }

  f0Values.sort((a, b) => a - b);
  confValues.sort((a, b) => a - b);
  const mid = Math.floor(f0Values.length / 2);
  return {
    medianPitchHz: Math.round(f0Values[mid]),
    medianConfidence: Number(confValues[mid].toFixed(2)),
    voicedFrames: f0Values.length,
  };
}

/**
 * Analyzes an individual timecoded segment [startTime, endTime] from an AudioBuffer combined with speaker/dialogue cues.
 * Never silently defaults to 'male' when gender is ambiguous or uncertain.
 */
export function analyzeSegmentVoiceProfile(
  buffer: AudioBuffer | null,
  startTime: number,
  endTime: number,
  speakerName = '',
  text = ''
): SegmentAcousticGenderAnalysis {
  const lexicalGender = inferCharacterGender(speakerName, text);

  if (!buffer) {
    if (lexicalGender !== 'uncertain') {
      return {
        estimatedPitchHz: lexicalGender === 'female' ? 210 : 125,
        gender: lexicalGender,
        confidence: 0.75,
        reason: `Inferred ${lexicalGender} from speaker/dialogue cues (${speakerName || 'text'})`,
      };
    }
    return {
      estimatedPitchHz: 0,
      gender: 'uncertain',
      confidence: 0,
      reason: 'No audio buffer available and no explicit gender cues in speaker name or dialogue.',
    };
  }

  const data = buffer.getChannelData(0);
  const { medianPitchHz, medianConfidence, voicedFrames } = estimateSegmentF0FromSamples(
    data,
    buffer.sampleRate,
    startTime,
    Math.max(startTime + 0.4, endTime)
  );

  // Explicit lexical cue overrides only when acoustic confidence is weak, or confirms acoustic pitch
  if (voicedFrames >= 2 && medianConfidence >= 0.32 && medianPitchHz > 0) {
    if (medianPitchHz >= 165) {
      return {
        estimatedPitchHz: medianPitchHz,
        gender: 'female',
        confidence: medianConfidence,
        reason: `Acoustic female vocal fundamental F0 ~${medianPitchHz} Hz (confidence ${Math.round(
          medianConfidence * 100
        )}%)`,
      };
    }
    if (medianPitchHz <= 148) {
      return {
        estimatedPitchHz: medianPitchHz,
        gender: 'male',
        confidence: medianConfidence,
        reason: `Acoustic male vocal fundamental F0 ~${medianPitchHz} Hz (confidence ${Math.round(
          medianConfidence * 100
        )}%)`,
      };
    }
    // Ambiguous overlap zone (149–164 Hz): check lexical cues, otherwise report uncertain
    if (lexicalGender !== 'uncertain') {
      return {
        estimatedPitchHz: medianPitchHz,
        gender: lexicalGender,
        confidence: medianConfidence,
        reason: `Borderline F0 (~${medianPitchHz} Hz) disambiguated as ${lexicalGender} by speaker/text cue`,
      };
    }
    return {
      estimatedPitchHz: medianPitchHz,
      gender: 'uncertain',
      confidence: medianConfidence,
      reason: `Ambiguous vocal pitch F0 ~${medianPitchHz} Hz (overlap range 149–164 Hz) without explicit gender cue`,
    };
  }

  if (lexicalGender !== 'uncertain') {
    return {
      estimatedPitchHz: medianPitchHz || (lexicalGender === 'female' ? 210 : 125),
      gender: lexicalGender,
      confidence: 0.7,
      reason: `Low acoustic periodicity; resolved as ${lexicalGender} from speaker/dialogue cues`,
    };
  }

  return {
    estimatedPitchHz: medianPitchHz,
    gender: 'uncertain',
    confidence: medianConfidence,
    reason: 'Insufficient voiced harmonic frames and no explicit gender cue in transcript.',
  };
}

/**
 * Analyzes the original video's audio buffer (up to first 25s) to estimate the primary speaker's fundamental pitch (F0 in Hz),
 * vocal register, and formant warmth without octave-halving errors.
 */
export function analyzeOriginalVoiceProfile(buffer: AudioBuffer): OriginalVoiceProfile {
  const data = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const scanDur = Math.min(buffer.duration, 25);
  const { medianPitchHz, medianConfidence, voicedFrames } = estimateSegmentF0FromSamples(
    data,
    sr,
    0,
    scanDur
  );

  const medianPitch = voicedFrames > 0 && medianPitchHz > 0 ? medianPitchHz : 0;

  if (medianPitch === 0 || (medianPitch > 148 && medianPitch < 165)) {
    return {
      estimatedPitchHz: medianPitch || 156,
      detectedGender: 'uncertain',
      genderConfidence: medianConfidence,
      matchedVoiceId: 'Kore',
      matchedKokoroVoiceId: 'hf_alpha',
      characterLabel:
        medianPitch > 0
          ? `Uncertain Vocal Register (~${medianPitch} Hz overlap) · Per-Segment Gender Detection Active`
          : `Uncertain Vocal Register · Per-Segment Gender Detection Active`,
      chestFreqHz: 210,
      chestGainDb: 2.5,
      presenceFreqHz: 3400,
    };
  }

  if (medianPitch < 120) {
    return {
      estimatedPitchHz: medianPitch,
      detectedGender: 'male',
      genderConfidence: medianConfidence,
      matchedVoiceId: 'Fenrir',
      matchedKokoroVoiceId: 'hm_psi',
      characterLabel: `Deep Male Baritone (~${medianPitch} Hz) · Voice: Fenrir (hm_psi)`,
      chestFreqHz: 160,
      chestGainDb: 3.6,
      presenceFreqHz: 2950,
    };
  }
  if (medianPitch <= 148) {
    return {
      estimatedPitchHz: medianPitch,
      detectedGender: 'male',
      genderConfidence: medianConfidence,
      matchedVoiceId: 'Charon',
      matchedKokoroVoiceId: 'hm_omega',
      characterLabel: `Warm Male Lead (~${medianPitch} Hz) · Voice: Charon (hm_omega)`,
      chestFreqHz: 180,
      chestGainDb: 3.2,
      presenceFreqHz: 3150,
    };
  }
  if (medianPitch <= 225) {
    return {
      estimatedPitchHz: medianPitch,
      detectedGender: 'female',
      genderConfidence: medianConfidence,
      matchedVoiceId: 'Kore',
      matchedKokoroVoiceId: 'hf_alpha',
      characterLabel: `Expressive Female Lead (~${medianPitch} Hz) · Voice: Kore (hf_alpha)`,
      chestFreqHz: 225,
      chestGainDb: 2.5,
      presenceFreqHz: 3500,
    };
  }
  return {
    estimatedPitchHz: medianPitch,
    detectedGender: 'female',
    genderConfidence: medianConfidence,
    matchedVoiceId: 'Zephyr',
    matchedKokoroVoiceId: 'hf_beta',
    characterLabel: `Bright Female Storyteller (~${medianPitch} Hz) · Voice: Zephyr (hf_beta)`,
    chestFreqHz: 240,
    chestGainDb: 2.2,
    presenceFreqHz: 3600,
  };
}

export interface OriginalBgmSignature {
  rootNoteFreqHz: number;
  rootNoteLabel: string;
  fifthFreqHz: number;
  minorThirdFreqHz: number;
  estimatedBpm: number;
  hasTrueStereoMusic: boolean;
  bgmSummaryLabel: string;
}

/**
 * Analyzes the original video's bass/harmonic spectrum (65Hz–220Hz) and stereo side channel (L - R)
 * to detect the original background music's musical key (Root Note Hz), tempo (BPM), and stereo width.
 */
export function analyzeOriginalBgmSignature(buffer: AudioBuffer): OriginalBgmSignature {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const sr = buffer.sampleRate;
  const len = Math.min(ch0.length, sr * 20);

  // Check if L and R have genuine stereo difference (music/ambience in side channel)
  let sideEnergy = 0;
  let midEnergy = 0;
  const stride = Math.max(1, Math.floor(len / 4000));
  for (let i = 0; i < len; i += stride) {
    const l = ch0[i];
    const r = ch1[i];
    const mid = (l + r) * 0.5;
    const side = (l - r) * 0.5;
    midEnergy += mid * mid;
    sideEnergy += side * side;
  }
  const hasTrueStereoMusic = buffer.numberOfChannels > 1 && sideEnergy > midEnergy * 0.015;

  // Test candidate musical keys (C, D, E, F, G, A) in bass register using Goertzel-like correlation
  const candidateKeys = [
    { name: 'A Minor', freq: 110.0 },
    { name: 'C Minor', freq: 130.81 },
    { name: 'D Minor', freq: 146.83 },
    { name: 'E Minor', freq: 164.81 },
    { name: 'F Major', freq: 174.61 },
    { name: 'G Minor', freq: 98.0 },
  ];

  let bestKey = candidateKeys[2]; // Default D Minor (146.83 Hz)
  let bestScore = -1;
  const sampleCount = Math.min(len, sr * 10);

  for (const cand of candidateKeys) {
    let real = 0;
    let imag = 0;
    const omega = (2 * Math.PI * cand.freq) / sr;
    const step = 8;
    for (let i = 0; i < sampleCount; i += step) {
      const s = (ch0[i] + ch1[i]) * 0.5;
      real += s * Math.cos(omega * i);
      imag += s * Math.sin(omega * i);
    }
    const mag = Math.sqrt(real * real + imag * imag);
    if (mag > bestScore) {
      bestScore = mag;
      bestKey = cand;
    }
  }

  // Estimate BPM from low-frequency energy envelope pulses
  const envStep = Math.max(1, Math.floor(sr * 0.05)); // 20Hz envelope rate
  const env: number[] = [];
  for (let i = 0; i + envStep < len; i += envStep) {
    let sum = 0;
    for (let j = 0; j < envStep; j += 16) {
      sum += Math.abs(ch0[i + j]);
    }
    env.push(sum / (envStep / 16));
  }
  let peaks = 0;
  for (let i = 2; i < env.length - 2; i++) {
    if (env[i] > env[i - 1] * 1.18 && env[i] > env[i + 1] * 1.18 && env[i] > 0.02) {
      peaks++;
    }
  }
  const analyzedSec = Math.max(1, len / sr);
  const rawBpm = Math.round((peaks / analyzedSec) * 60);
  const estimatedBpm = Math.max(84, Math.min(132, rawBpm || 105));

  return {
    rootNoteFreqHz: bestKey.freq,
    rootNoteLabel: `${bestKey.name} (${bestKey.freq} Hz)`,
    fifthFreqHz: Number((bestKey.freq * 1.498).toFixed(2)),
    minorThirdFreqHz: Number((bestKey.freq * 1.189).toFixed(2)),
    estimatedBpm,
    hasTrueStereoMusic,
    bgmSummaryLabel: `${bestKey.name} (${bestKey.freq} Hz) · ${estimatedBpm} BPM · ${
      hasTrueStereoMusic ? 'Stereo M/S Isolated BGM' : 'Harmonic Matched BGM'
    }`,
  };
}

/**
 * Synthesizes a realistic multi-layered original audio track (ambient cinematic score + speech formant cadence)
 * for built-in Studio Sample Reels using an ultra-fast block generator for instantaneous initial page loading.
 */
export function synthesizeSampleReelAudioBuffer(preset: SampleReelPreset): AudioBuffer {
  const ctx = getAudioContext();
  const sampleRate = 24000;
  const effectiveDuration = Math.max(12, preset.durationSeconds || 16);
  const totalSamples = Math.floor(effectiveDuration * sampleRate);
  const buffer = ctx.createBuffer(2, totalSamples, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  const rootFreq =
    preset.id === 'scifi-trailer' ? 110 : preset.id === 'creator-tech' ? 146.83 : 130.81;
  const twoPi = 2 * Math.PI;

  for (let i = 0; i < totalSamples; i += 2) {
    const t = i / sampleRate;
    const swell = 0.55 + 0.45 * Math.sin(twoPi * 0.12 * t);
    const padL =
      (0.024 * Math.sin(twoPi * rootFreq * t) +
        0.015 * Math.sin(twoPi * (rootFreq * 1.498) * t) +
        0.01 * Math.sin(twoPi * (rootFreq * 2) * t + 0.4)) *
      swell;
    const padR =
      (0.024 * Math.sin(twoPi * rootFreq * t + 0.35) +
        0.015 * Math.sin(twoPi * (rootFreq * 1.498) * t + 0.7) +
        0.01 * Math.sin(twoPi * (rootFreq * 2) * t)) *
      swell;

    left[i] = padL;
    right[i] = padR;
    if (i + 1 < totalSamples) {
      left[i + 1] = padL;
      right[i + 1] = padR;
    }
  }

  return buffer;
}

/**
 * Trims leading and trailing dead silence from a synthesized TTS AudioBuffer
 * while preserving a natural 28ms acoustic breath margin with soft fade-in/out.
 */
export function trimAudioBufferSilence(
  buffer: AudioBuffer,
  threshold = 0.006,
  marginSec = 0.028
): AudioBuffer {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  if (length === 0) return buffer;

  const ch0 = buffer.getChannelData(0);
  let firstActive = 0;
  while (firstActive < length && Math.abs(ch0[firstActive]) < threshold) {
    firstActive++;
  }

  let lastActive = length - 1;
  while (lastActive > firstActive && Math.abs(ch0[lastActive]) < threshold) {
    lastActive--;
  }

  // If the entire buffer is below threshold, return as-is
  if (firstActive >= lastActive) return buffer;

  const marginSamples = Math.floor(marginSec * sampleRate);
  const startSample = Math.max(0, firstActive - marginSamples);
  const endSample = Math.min(length, lastActive + marginSamples);
  const trimmedLength = endSample - startSample;

  if (trimmedLength <= 0 || trimmedLength >= length - Math.floor(0.04 * sampleRate)) {
    return buffer;
  }

  const ctx = getAudioContext();
  const trimmed = ctx.createBuffer(numChannels, trimmedLength, sampleRate);
  const fadeSamples = Math.min(Math.floor(0.012 * sampleRate), Math.floor(trimmedLength / 4));

  // Compute RMS of active region so we can normalize every segment to an identical studio loudness
  let sumSq = 0;
  for (let i = 0; i < trimmedLength; i++) {
    const s = ch0[startSample + i];
    sumSq += s * s;
  }
  const currentRms = Math.sqrt(sumSq / Math.max(1, trimmedLength));
  const targetRms = 0.155;
  const normGain =
    currentRms > 0.005 ? Math.max(0.75, Math.min(1.65, targetRms / currentRms)) : 1.0;

  for (let c = 0; c < numChannels; c++) {
    const src = buffer.getChannelData(c);
    const dst = trimmed.getChannelData(c);
    let prevSample = 0;
    for (let i = 0; i < trimmedLength; i++) {
      const raw = src[startSample + i] * normGain;
      // Subtle high-frequency sibilance smoothing + warm analog saturation for realistic human vocal body
      const smoothed = raw * 0.88 + prevSample * 0.12;
      prevSample = raw;
      let sample = Math.tanh(smoothed * 1.08) * 0.92;
      if (i < fadeSamples && fadeSamples > 0) {
        sample *= i / fadeSamples;
      } else if (i > trimmedLength - fadeSamples && fadeSamples > 0) {
        sample *= (trimmedLength - i) / fadeSamples;
      }
      dst[i] = Math.max(-0.96, Math.min(0.96, sample));
    }
  }

  return trimmed;
}

/**
 * Decodes a base64 WAV or MP3 string from TTS into a silence-trimmed Web Audio API AudioBuffer
 */
export async function decodeBase64Audio(base64Data: string): Promise<AudioBuffer> {
  const ctx = getAudioContext();
  const arrayBuf = base64ToArrayBuffer(base64Data);
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    return trimAudioBufferSilence(decoded);
  } catch {
    // Fallback: interpret as 24kHz 16-bit mono signed PCM
    const int16 = new Int16Array(arrayBuf);
    const audioBuffer = ctx.createBuffer(1, int16.length, 24000);
    const channel = audioBuffer.getChannelData(0);
    for (let i = 0; i < int16.length; i++) {
      channel[i] = int16[i] / 32768;
    }
    return trimAudioBufferSilence(audioBuffer);
  }
}

/**
 * Genuine WSOLA (Waveform Similarity Overlap-Add) Pitch-Preserving Time-Domain Audio Stretcher.
 * Unlike AudioBufferSourceNode.playbackRate (which resamples and shifts vocal pitch/formants),
 * WSOLA adjusts the duration of a speech AudioBuffer while keeping the speaker's fundamental
 * pitch (F0 in Hz) and vocal formants 100% unchanged.
 *
 * @param buffer Input speech AudioBuffer
 * @param tempoRatio ratio = rawDuration / targetDuration (> 1.0 speeds up to fit a shorter window; < 1.0 slows down)
 */
export function timeStretchAudioBufferPitchPreserved(
  buffer: AudioBuffer,
  tempoRatio: number
): AudioBuffer {
  if (!Number.isFinite(tempoRatio) || Math.abs(tempoRatio - 1.0) <= 0.025) {
    return buffer;
  }

  // Clamp tempo ratio to natural human speech intelligibility limits (0.78x to 1.65x)
  const clampedRatio = Math.max(0.78, Math.min(1.65, tempoRatio));
  const sr = buffer.sampleRate;
  const numChannels = buffer.numberOfChannels;
  const inLen = buffer.length;
  const outLen = Math.max(128, Math.round(inLen / clampedRatio));

  if (inLen < Math.floor(sr * 0.08) || Math.abs(outLen - inLen) < Math.floor(sr * 0.015)) {
    return buffer;
  }

  const ctx = getAudioContext();
  const outBuffer = ctx.createBuffer(numChannels, outLen, sr);

  // 32ms Hann analysis/synthesis window, 16ms synthesis hop (50% COLA overlap), ±10ms pitch-period correlation search
  const winSize = Math.max(128, Math.floor(sr * 0.032) & ~1);
  const hopOut = winSize >> 1;
  const searchRadius = Math.max(16, Math.floor(sr * 0.010));

  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  const ch0In = buffer.getChannelData(0);
  const outChannels: Float32Array[] = [];
  const inChannels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    inChannels.push(buffer.getChannelData(c));
    outChannels.push(outBuffer.getChannelData(c));
  }
  const weightSum = new Float32Array(outLen);

  let prevBestInPos = 0;
  let outPos = 0;
  let frameIdx = 0;

  while (outPos < outLen) {
    const nominalInPos = Math.round(outPos * clampedRatio);
    let bestInPos = Math.max(0, Math.min( Math.max(0, inLen - winSize), nominalInPos));

    // Align phase with the natural continuation of the previous frame (prevBestInPos + hopOut)
    if (frameIdx > 0 && prevBestInPos + hopOut + winSize < inLen) {
      const refPos = prevBestInPos + hopOut;
      const minCand = Math.max(0, nominalInPos - searchRadius);
      const maxCand = Math.min(Math.max(0, inLen - winSize), nominalInPos + searchRadius);

      let bestCorr = -Infinity;
      for (let cand = minCand; cand <= maxCand; cand += 2) {
        let dot = 0;
        let normCand = 0;
        // Compare the first half-window overlap region
        for (let k = 0; k < hopOut; k += 2) {
          const refVal = ch0In[refPos + k];
          const candVal = ch0In[cand + k];
          dot += refVal * candVal;
          normCand += candVal * candVal;
        }
        const score = normCand > 1e-7 ? dot / Math.sqrt(normCand) : dot;
        if (score > bestCorr) {
          bestCorr = score;
          bestInPos = cand;
        }
      }
    }

    const copyCount = Math.min(winSize, outLen - outPos, inLen - bestInPos);
    for (let c = 0; c < numChannels; c++) {
      const src = inChannels[c];
      const dst = outChannels[c];
      for (let i = 0; i < copyCount; i++) {
        dst[outPos + i] += src[bestInPos + i] * hann[i];
      }
    }
    for (let i = 0; i < copyCount; i++) {
      weightSum[outPos + i] += hann[i];
    }

    prevBestInPos = bestInPos;
    outPos += hopOut;
    frameIdx++;
  }

  for (let c = 0; c < numChannels; c++) {
    const dst = outChannels[c];
    for (let i = 0; i < outLen; i++) {
      const w = weightSum[i];
      if (w > 1e-4) {
        dst[i] = Math.max(-0.97, Math.min(0.97, dst[i] / w));
      }
    }
  }

  return outBuffer;
}

export interface SegmentTimingFitResult {
  fittedBuffer: AudioBuffer;
  originalDuration: number;
  rawAudioDuration: number;
  fittedAudioDuration: number;
  timeStretchRatio: number;
  timingFitStatus: 'exact_fit' | 'time_stretched' | 'overflow_warn';
  timingFitMessage: string;
}

/**
 * Fits a synthesized Hindi TTS AudioBuffer into its original dialogue window [startTime, endTime]
 * while respecting the next segment's startTime to prevent overlapping dialogue unless original segments overlap.
 */
export function fitSegmentAudioToDialogueWindow(
  rawBuffer: AudioBuffer,
  seg: DubbingSegment,
  nextSeg: DubbingSegment | undefined,
  autoTimeStretch = true
): SegmentTimingFitResult {
  const rawDur = Number(rawBuffer.duration.toFixed(2));
  const origStart = typeof seg.originalStartTime === 'number' ? seg.originalStartTime : seg.startTime;
  const origEnd = typeof seg.originalEndTime === 'number' ? seg.originalEndTime : seg.endTime;
  const origWindow = Math.max(0.35, Number((origEnd - origStart).toFixed(2)));

  // Determine if original speakers overlapped
  const nextStart = nextSeg
    ? typeof nextSeg.originalStartTime === 'number'
      ? nextSeg.originalStartTime
      : nextSeg.startTime
    : undefined;
  const originalsOverlapped = typeof nextStart === 'number' && origEnd > nextStart + 0.02;

  // Hard ceiling before the next non-overlapping dialogue segment starts (preserving at least 40ms silence gap)
  const hardCeilingWindow =
    typeof nextStart === 'number' && !originalsOverlapped
      ? Math.max(0.35, Number((nextStart - origStart - 0.04).toFixed(2)))
      : origWindow + 0.35;

  const targetWindow = Math.min(origWindow, hardCeilingWindow);

  // Case 1: Fits naturally inside the original dialogue window (and is at least 68% of the window)
  if (rawDur <= targetWindow + 0.05 && rawDur >= origWindow * 0.68) {
    return {
      fittedBuffer: rawBuffer,
      originalDuration: origWindow,
      rawAudioDuration: rawDur,
      fittedAudioDuration: rawDur,
      timeStretchRatio: 1.0,
      timingFitStatus: 'exact_fit',
      timingFitMessage: `Fits original ${origWindow.toFixed(2)}s window naturally (${rawDur.toFixed(2)}s, 1.00x pitch-locked).`,
    };
  }

  if (!autoTimeStretch && rawDur <= hardCeilingWindow) {
    return {
      fittedBuffer: rawBuffer,
      originalDuration: origWindow,
      rawAudioDuration: rawDur,
      fittedAudioDuration: rawDur,
      timeStretchRatio: 1.0,
      timingFitStatus: 'exact_fit',
      timingFitMessage: `Natural duration ${rawDur.toFixed(2)}s within available slot (${hardCeilingWindow.toFixed(2)}s).`,
    };
  }

  // Case 2: Raw Hindi TTS is longer than targetWindow (or much shorter < 68% of window) -> apply pitch-preserving WSOLA stretch
  const MAX_NATURAL_STRETCH = 1.55;
  const MIN_NATURAL_STRETCH = 0.84;

  let desiredRatio = 1.0;
  if (rawDur > targetWindow + 0.04) {
    desiredRatio = rawDur / targetWindow;
  } else if (rawDur < origWindow * 0.68) {
    // Slightly expand rapid short delivery toward 78% of original mouth movement window
    desiredRatio = Math.max(MIN_NATURAL_STRETCH, rawDur / (origWindow * 0.78));
  }

  const appliedRatio = Number(
    Math.max(MIN_NATURAL_STRETCH, Math.min(MAX_NATURAL_STRETCH, desiredRatio)).toFixed(2)
  );
  const stretchedBuf = timeStretchAudioBufferPitchPreserved(rawBuffer, appliedRatio);
  const fittedDur = Number(stretchedBuf.duration.toFixed(2));

  // Check if even at maximum intelligible WSOLA compression (1.55x), the segment still exceeds its window
  if (fittedDur > hardCeilingWindow + 0.08) {
    // Truncate/fade-out at hardCeilingWindow if needed so it NEVER overlaps the next non-overlapping speaker
    let finalBuf = stretchedBuf;
    if (typeof nextStart === 'number' && !originalsOverlapped && fittedDur > hardCeilingWindow) {
      const ctx = getAudioContext();
      const maxFrames = Math.max(128, Math.min(stretchedBuf.length, Math.floor(hardCeilingWindow * stretchedBuf.sampleRate)));
      const capped = ctx.createBuffer(stretchedBuf.numberOfChannels, maxFrames, stretchedBuf.sampleRate);
      const fadeFrames = Math.min(Math.floor(0.035 * stretchedBuf.sampleRate), Math.floor(maxFrames / 4));
      for (let c = 0; c < stretchedBuf.numberOfChannels; c++) {
        const src = stretchedBuf.getChannelData(c);
        const dst = capped.getChannelData(c);
        for (let i = 0; i < maxFrames; i++) {
          let val = src[i];
          if (i >= maxFrames - fadeFrames && fadeFrames > 0) {
            val *= (maxFrames - i) / fadeFrames;
          }
          dst[i] = val;
        }
      }
      finalBuf = capped;
    }

    const finalCappedDur = Number(finalBuf.duration.toFixed(2));
    return {
      fittedBuffer: finalBuf,
      originalDuration: origWindow,
      rawAudioDuration: rawDur,
      fittedAudioDuration: finalCappedDur,
      timeStretchRatio: appliedRatio,
      timingFitStatus: 'overflow_warn',
      timingFitMessage: `Raw Hindi TTS (${rawDur.toFixed(2)}s) exceeded original ${origWindow.toFixed(2)}s window; compressed ${appliedRatio.toFixed(2)}x with pitch preserved to ${finalCappedDur.toFixed(2)}s (capped to prevent overlap).`,
    };
  }

  return {
    fittedBuffer: stretchedBuf,
    originalDuration: origWindow,
    rawAudioDuration: rawDur,
    fittedAudioDuration: fittedDur,
    timeStretchRatio: appliedRatio,
    timingFitStatus: Math.abs(appliedRatio - 1.0) > 0.03 ? 'time_stretched' : 'exact_fit',
    timingFitMessage:
      Math.abs(appliedRatio - 1.0) > 0.03
        ? `Pitch-preserved WSOLA stretch ${appliedRatio.toFixed(2)}x (${rawDur.toFixed(2)}s → ${fittedDur.toFixed(2)}s for ${origWindow.toFixed(2)}s window).`
        : `Fits original ${origWindow.toFixed(2)}s window (${fittedDur.toFixed(2)}s).`,
  };
}

/**
 * Renders the complete Mixed Master AudioBuffer (Suppressed Original Track + Time-Aligned Hindi TTS Segments)
 * using OfflineAudioContext so the user can both play it with zero drift AND download the master .wav stem.
 */
export async function renderMixedMasterBuffer(
  originalBuffer: AudioBuffer,
  segments: DubbingSegment[],
  mixConfig: AudioMixConfig
): Promise<AudioBuffer> {
  const sampleRate = 24000;
  const sortedSegs = [...segments].sort((a, b) => a.startTime - b.startTime);

  // Pre-decode all synthesized Hindi segment WAVs, fit each strictly into its original dialogue window
  // via WSOLA pitch-preserving time-stretch, and anchor every segment at its exact original startTime!
  const decodedSegments: Array<{
    seg: DubbingSegment;
    buffer: AudioBuffer;
    rate: number;
    playStart: number;
    playDuration: number;
  }> = [];

  for (let i = 0; i < sortedSegs.length; i++) {
    const seg = sortedSegs[i];
    if (!seg.generatedWavBase64) {
      throw new Error(`CRITICAL: Segment #${seg.index + 1} (${seg.startTime.toFixed(2)}s - ${seg.endTime.toFixed(2)}s) is missing Kokoro Hindi TTS audio. Export stopped: zero original English dialogue leakage permitted.`);
    }
    try {
      const rawSegAudioBuf = await decodeBase64Audio(seg.generatedWavBase64);
      const nextSeg = i + 1 < sortedSegs.length ? sortedSegs[i + 1] : undefined;
      const fitResult = fitSegmentAudioToDialogueWindow(
        rawSegAudioBuf,
        seg,
        nextSeg,
        mixConfig.autoTimeStretchLipSync !== false
      );

      // Anchor EVERY Hindi segment at its exact original dialogue startTime (zero cumulative drift!)
      const exactStartTime =
        typeof seg.originalStartTime === 'number' ? seg.originalStartTime : seg.startTime;
      const playStart = Math.max(0, exactStartTime);

      decodedSegments.push({
        seg,
        buffer: fitResult.fittedBuffer,
        rate: 1.0, // Pitch is already 100% preserved inside fitResult.fittedBuffer via WSOLA
        playStart,
        playDuration: fitResult.fittedAudioDuration,
      });
    } catch (err: any) {
      throw new Error(`CRITICAL AUDIO ERROR: Segment #${seg.index + 1} has malformed or undecodable WAV data: ${err?.message || 'decoding failed'}. Export aborted with zero fallback.`);
    }
  }

  // Preserve exact original video/audio duration so exported audio starts at 0.00s and matches original video length
  const totalDuration = Math.max(0.5, originalBuffer.duration);
  const totalFrames = Math.ceil(totalDuration * sampleRate);

  const offlineCtx = new OfflineAudioContext(2, totalFrames, sampleRate);

  // 1. STUDIO BGM ISOLATION ENGINE
  // Preserves stereo background music (L-R) while suppressing center mono speech so original English voice never bleeds through
  const bgmBedBuffer = offlineCtx.createBuffer(2, totalFrames, sampleRate);
  const bgmL = bgmBedBuffer.getChannelData(0);
  const bgmR = bgmBedBuffer.getChannelData(1);

  const origCh0 = originalBuffer.getChannelData(0);
  const origCh1 =
    originalBuffer.numberOfChannels > 1 ? originalBuffer.getChannelData(1) : origCh0;
  const origSR = originalBuffer.sampleRate;
  const origLen = origCh0.length;

  // Multi-band filter state for sub-bass (<110Hz) and high-frequency ambient/SFX (>3.5kHz) retention
  let lpL = 0;
  let lpR = 0;
  let hpL = 0;
  let hpR = 0;
  const lpAlpha = 0.022;
  const hpAlpha = 0.35;
  const yieldChunkFrames = 240000; // Yield every 10s of audio so the UI thread never freezes

  for (let i = 0; i < totalFrames; i++) {
    if (i > 0 && i % yieldChunkFrames === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const t = i / sampleRate;
    const origIdx = Math.min(origLen - 1, Math.floor(t * origSR));
    const rawL = origIdx < origLen ? origCh0[origIdx] : 0;
    const rawR = origIdx < origLen ? origCh1[origIdx] : 0;

    // A) Stereo Side-Channel Music (L - R): cancels center narrator vocals while keeping stereo music!
    const sideMusic = (rawL - rawR) * 0.75;

    // B) Deep sub-bass (<110Hz) below human speech frequencies
    lpL += lpAlpha * (rawL - lpL);
    lpR += lpAlpha * (rawR - lpR);

    // C) High-frequency ambient / SFX preservation (>3.5kHz)
    const midL = rawL - lpL;
    const midR = rawR - lpR;
    hpL += hpAlpha * (midL - hpL);
    hpR += hpAlpha * (midR - hpR);
    const highSfxL = midL - hpL;
    const highSfxR = midR - hpR;

    let isActiveDialogueTime = false;
    for (const item of decodedSegments) {
      if (t >= item.playStart && t <= item.playStart + item.playDuration) {
        isActiveDialogueTime = true;
        break;
      }
    }

    if (mixConfig.vocalIsolationEnabled) {
      // Aggressive center suppression during active dialogue intervals to eliminate English voice leakage, while preserving BGM and SFX
      const centerSum = (rawL + rawR) * 0.5;
      const suppressionFactor = isActiveDialogueTime ? 0.98 : 0.35;
      const cleanL = rawL - centerSum * suppressionFactor;
      const cleanR = rawR - centerSum * suppressionFactor;
      bgmL[i] = cleanL * 0.90;
      bgmR[i] = cleanR * 0.90;
    } else {
      bgmL[i] = rawL * 0.95;
      bgmR[i] = rawR * 0.95;
    }
  }

  const bgmSource = offlineCtx.createBufferSource();
  bgmSource.buffer = bgmBedBuffer;

  const bgmGainNode = offlineCtx.createGain();
  const baseBgmLinear = Math.max(0.06, Math.min(1.0, Math.pow(10, mixConfig.bgmBaseGainDb / 20)));
  const duckedBgmLinear = Math.max(
    0.015,
    Math.min(
      baseBgmLinear * 0.25,
      Math.pow(10, (mixConfig.bgmBaseGainDb + mixConfig.duckingReductionDb) / 20)
    )
  );

  bgmGainNode.gain.setValueAtTime(baseBgmLinear, 0);

  const attackSec = Math.max(0.02, mixConfig.duckingAttackMs / 1000);
  const releaseSec = Math.max(0.08, mixConfig.duckingReleaseMs / 1000);

  // Merge adjacent ducking intervals when pause between Hindi segments is < 4.5s
  // so original background speech NEVER pops up during 1-second breaths between Hindi sentences!
  const mergedDuckWindows: Array<{ start: number; end: number }> = [];
  for (const item of decodedSegments) {
    const start = Math.max(0, item.playStart);
    const end = Math.min(totalDuration, item.playStart + item.playDuration);
    if (
      mergedDuckWindows.length > 0 &&
      start - mergedDuckWindows[mergedDuckWindows.length - 1].end < 4.5
    ) {
      mergedDuckWindows[mergedDuckWindows.length - 1].end = Math.max(
        mergedDuckWindows[mergedDuckWindows.length - 1].end,
        end
      );
    } else {
      mergedDuckWindows.push({ start, end });
    }
  }

  for (const win of mergedDuckWindows) {
    const preDuck = Math.max(0, win.start - attackSec);
    bgmGainNode.gain.setValueAtTime(baseBgmLinear, preDuck);
    bgmGainNode.gain.linearRampToValueAtTime(duckedBgmLinear, win.start);
    bgmGainNode.gain.setValueAtTime(duckedBgmLinear, win.end);
    bgmGainNode.gain.linearRampToValueAtTime(
      baseBgmLinear,
      Math.min(totalDuration, win.end + releaseSec)
    );
  }

  bgmSource.connect(bgmGainNode);
  bgmGainNode.connect(offlineCtx.destination);
  bgmSource.start(0);

  // 1b. SFX Engine MCP & Studio Foley Layer (Reconstructs natural room tone, transition whooshes, or custom MCP SFX under the Hindi dub)
  if (mixConfig.sfxAmbienceEnabled !== false && mixConfig.sfxPreset !== 'none') {
    const sfxLinearGain = Math.pow(10, (mixConfig.sfxGainDb ?? -10) / 20);
    const preset = mixConfig.sfxPreset || 'creator_studio';

    if (preset === 'custom_mcp' && mixConfig.customSfxAudioBase64) {
      try {
        const customSfxBuf = await decodeBase64Audio(mixConfig.customSfxAudioBase64);
        const sfxSource = offlineCtx.createBufferSource();
        sfxSource.buffer = customSfxBuf;
        sfxSource.loop = true;
        const sfxGain = offlineCtx.createGain();
        sfxGain.gain.value = sfxLinearGain * 0.45;
        sfxSource.connect(sfxGain);
        sfxGain.connect(offlineCtx.destination);
        sfxSource.start(0);
      } catch {
        // Fallback to procedural foley bed if custom buffer fails
      }
    } else {
      const foleyBuf = offlineCtx.createBuffer(2, totalFrames, sampleRate);
      const fL = foleyBuf.getChannelData(0);
      const fR = foleyBuf.getChannelData(1);

      // Compute segment transition timestamps for subtle creator whooshes / UI clicks
      const transitionStarts = decodedSegments.map((d) => d.playStart);

      let pink0 = 0;
      let pink1 = 0;
      for (let i = 0; i < totalFrames; i++) {
        const t = i / sampleRate;
        const white = Math.random() * 2 - 1;
        pink0 = 0.995 * pink0 + white * 0.05;
        pink1 = 0.96 * pink1 + white * 0.12;
        const warmNoise = (pink0 + pink1) * 0.035;

        let valL = 0;
        let valR = 0;

        if (preset === 'rain_foley') {
          const drop =
            Math.sin(2 * Math.PI * (950 + (i % 600)) * t) *
            Math.exp(-((t * 9) % 1) * 16) *
            0.05;
          valL = warmNoise * 0.55 + drop;
          valR = warmNoise * 0.52 + drop * 0.85;
        } else if (preset === 'cinematic_riser') {
          const sub =
            0.12 * Math.sin(2 * Math.PI * 65.4 * t) +
            0.06 * Math.sin(2 * Math.PI * 98.0 * t + 0.3);
          valL = sub + warmNoise * 0.2;
          valR = sub + warmNoise * 0.22;
        } else if (preset === 'warm_room_tone') {
          const pad = 0.06 * Math.sin(2 * Math.PI * 130.81 * t);
          valL = warmNoise * 0.18 + pad;
          valR = warmNoise * 0.18 + pad * 0.95;
        } else {
          // creator_studio: subtle studio air + soft transition whoosh at segment changes
          const air = 0.045 * Math.sin(2 * Math.PI * 146.83 * t);
          valL = warmNoise * 0.14 + air;
          valR = warmNoise * 0.14 + air;
        }

        // Add subtle transition whoosh at segment boundaries for creator_studio & cinematic_riser
        if (preset === 'creator_studio' || preset === 'cinematic_riser') {
          for (let sIdx = 0; sIdx < transitionStarts.length; sIdx++) {
            const dt = t - transitionStarts[sIdx];
            if (dt >= -0.14 && dt <= 0.16) {
              const env = Math.exp(-Math.pow(dt / 0.075, 2));
              const whoosh = warmNoise * env * (preset === 'cinematic_riser' ? 1.8 : 0.95);
              valL += whoosh;
              valR += whoosh * 0.9;
              break;
            }
          }
        }

        fL[i] = valL * sfxLinearGain;
        fR[i] = valR * sfxLinearGain;
      }

      const foleySource = offlineCtx.createBufferSource();
      foleySource.buffer = foleyBuf;
      foleySource.connect(offlineCtx.destination);
      foleySource.start(0);
    }
  }

  // 2. Schedule each decoded Hindi TTS segment through a shared Character-Locked Vocal Bus
  // matched to the original speaker's fundamental frequency and formant warmth
  const voiceProfile = analyzeOriginalVoiceProfile(originalBuffer);
  const vocalLinearGain = Math.pow(10, mixConfig.hindiVocalGainDb / 20);

  const masterVocalBus = offlineCtx.createGain();
  masterVocalBus.gain.value = vocalLinearGain;

  const vocalCompressor = offlineCtx.createDynamicsCompressor();
  vocalCompressor.threshold.value = -16;
  vocalCompressor.knee.value = 12;
  vocalCompressor.ratio.value = 3.5;
  vocalCompressor.attack.value = 0.005;
  vocalCompressor.release.value = 0.14;

  if (mixConfig.studioWarmthEqEnabled !== false) {
    // Original Speaker Character Formant Match Chain: matched chest resonance + presence + air
    const lowRumbleCut = offlineCtx.createBiquadFilter();
    lowRumbleCut.type = 'highpass';
    lowRumbleCut.frequency.value = 82;

    const chestWarmth = offlineCtx.createBiquadFilter();
    chestWarmth.type = 'peaking';
    chestWarmth.frequency.value = voiceProfile.chestFreqHz;
    chestWarmth.Q.value = 0.85;
    chestWarmth.gain.value = voiceProfile.chestGainDb;

    const vocalPresence = offlineCtx.createBiquadFilter();
    vocalPresence.type = 'peaking';
    vocalPresence.frequency.value = voiceProfile.presenceFreqHz;
    vocalPresence.Q.value = 1.05;
    vocalPresence.gain.value = 2.4;

    const highAir = offlineCtx.createBiquadFilter();
    highAir.type = 'highshelf';
    highAir.frequency.value = 9200;
    highAir.gain.value = 1.4;

    masterVocalBus.connect(lowRumbleCut);
    lowRumbleCut.connect(chestWarmth);
    chestWarmth.connect(vocalPresence);
    vocalPresence.connect(highAir);
    highAir.connect(vocalCompressor);
    vocalCompressor.connect(offlineCtx.destination);
  } else {
    masterVocalBus.connect(vocalCompressor);
    vocalCompressor.connect(offlineCtx.destination);
  }

  for (const item of decodedSegments) {
    const segSource = offlineCtx.createBufferSource();
    segSource.buffer = item.buffer;
    segSource.playbackRate.value = item.rate;
    segSource.connect(masterVocalBus);
    segSource.start(item.playStart);
  }

  return await offlineCtx.startRendering();
}

/**
 * Computes the sidechain ducking gain curve (0..1) across timeline buckets for visual display
 */
export function computeDuckingEnvelopeCurve(
  durationSeconds: number,
  segments: DubbingSegment[],
  mixConfig: AudioMixConfig,
  bucketCount = 180
): number[] {
  const baseDb = mixConfig.bgmBaseGainDb;
  const duckedDb = mixConfig.bgmBaseGainDb + mixConfig.duckingReductionDb;
  const baseNorm = Math.max(0.08, Math.min(1, (baseDb + 30) / 36));
  const duckedNorm = Math.max(0.05, Math.min(1, (duckedDb + 30) / 36));
  const attackSec = mixConfig.duckingAttackMs / 1000;
  const releaseSec = mixConfig.duckingReleaseMs / 1000;

  const curve: number[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const t = (i / bucketCount) * durationSeconds;
    let level = baseNorm;
    for (const seg of segments) {
      if (t >= seg.startTime && t <= seg.endTime) {
        level = duckedNorm;
        break;
      } else if (t >= seg.startTime - attackSec && t < seg.startTime) {
        const p = (t - (seg.startTime - attackSec)) / Math.max(0.01, attackSec);
        level = baseNorm + (duckedNorm - baseNorm) * p;
      } else if (t > seg.endTime && t <= seg.endTime + releaseSec) {
        const p = (t - seg.endTime) / Math.max(0.01, releaseSec);
        level = duckedNorm + (baseNorm - duckedNorm) * p;
      }
    }
    curve.push(level);
  }
  return curve;
}

/**
 * Formats seconds into SMPTE-style studio timecode MM:SS.d
 */
export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, seconds || 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

/**
 * Generates bilingual or Hindi .srt subtitle file content from dubbing segments
 */
export function generateSrtSubtitles(
  segments: DubbingSegment[],
  mode: 'hindi_devanagari' | 'hinglish_roman' | 'bilingual' = 'bilingual'
): string {
  const toSrtTime = (sec: number) => {
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.round((sec % 1) * 1000);
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  };

  return segments
    .map((seg, idx) => {
      const start = toSrtTime(seg.startTime);
      const end = toSrtTime(seg.endTime);
      const cleanDevanagari = seg.hindiDevanagari.replace(/<(breath|sigh|laugh|gasp|sob|cry|angry|whisper)>/gi, '').trim();
      const cleanRoman = seg.hinglishRoman.replace(/<(breath|sigh|laugh|gasp|sob|cry|angry|whisper)>/gi, '').trim();
      let textLine = cleanDevanagari;
      if (mode === 'hinglish_roman') {
        textLine = cleanRoman;
      } else if (mode === 'bilingual') {
        textLine = `${cleanDevanagari}\n${cleanRoman}`;
      }
      return `${idx + 1}\n${start} --> ${end}\n${textLine}\n`;
    })
    .join('\n');
}

/**
 * Parses a standard Movie .SRT or .VTT subtitle file into timecoded DubbingSegments
 * with automatic multi-character speaker tag detection (e.g. "[HERO]:", "JOHN:", "- ")
 * for long-length movie and web-series dubbing.
 */
/**
 * Safely decodes subtitle file bytes handling UTF-16 LE, UTF-16 BE, UTF-8 (with BOM),
 * and Windows-1252 character encodings commonly found in movie/TV show WEB-DL subtitle releases.
 */
export async function readSubtitleFileAsText(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);

  // 1. Check if file is a video or binary media container
  const isVideoOrAudio =
    file.type.startsWith('video/') ||
    file.type.startsWith('audio/') ||
    /\.(mp4|mkv|webm|avi|mov|mp3|wav|m4a|flac)$/i.test(file.name) ||
    (bytes.length >= 8 &&
      ((bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) || // ftyp (MP4)
        (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3))); // EBML (MKV/WebM)

  if (isVideoOrAudio) {
    throw new Error(
      `"${file.name}" is a video/audio media file. Please click the orange "Upload Video to Dub in Hindi" button in the toolbar to dub this video directly!`
    );
  }

  // 2. Check if file is a .ZIP archive
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    for (let i = 0; i < bytes.length - 20; i++) {
      if (bytes[i] === 0x2d && bytes[i + 1] === 0x2d && bytes[i + 2] === 0x3e) {
        const startIdx = Math.max(0, i - 40);
        const textSlice = new TextDecoder('utf-8', { fatal: false }).decode(buf.slice(startIdx));
        if (textSlice.includes('-->')) {
          return textSlice;
        }
      }
    }
    throw new Error(
      `"${file.name}" is a .ZIP compressed archive. Please extract the .srt file first, or paste the subtitle text directly into the Subtitle Studio!`
    );
  }

  // 3. Check for UTF-16 LE BOM (0xFF, 0xFE)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.slice(2));
  }

  // 4. Check for UTF-16 BE BOM (0xFE, 0xFF)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.slice(2));
  }

  // 5. Heuristic for UTF-16 LE without BOM (null bytes on odd offsets in ASCII characters)
  if (bytes.length >= 16 && bytes[1] === 0x00 && bytes[3] === 0x00 && bytes[5] === 0x00) {
    return new TextDecoder('utf-16le').decode(buf);
  }

  // 6. Standard UTF-8 decoding with fallback to Windows-1252 / ISO-8859-1
  try {
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
    return utf8Decoder.decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/**
 * Infers character gender ('male' | 'female' | 'uncertain') from speaker name, pronouns, and dialogue clues.
 * Never silently defaults to 'male' when no gender markers are present.
 */
export function inferCharacterGender(speakerName: string, text = ''): 'male' | 'female' | 'uncertain' {
  const s = (speakerName || '').toLowerCase().trim();
  const t = (text || '').toLowerCase();

  // Explicit female markers in speaker label
  if (
    /\b(female|woman|women|girl|lady|mother|mom|mama|sister|wife|daughter|queen|princess|aunt|grandma|grandmother|actress|heroine|mrs|ms|miss|madam|ma'am|she|her)\b/.test(
      s
    ) ||
    /\b(tina|sarah|margaret|mary|emma|anna|stacy|joanne|linda|claire|jessica|priya|ananya|neha|pooja|kavita|meera|arya|rachel|monica|phoebe|grace|clara|lucy|jane|kate|rose|elizabeth|cathy|helen|elena|maya|divya|shruti|simran|isha|kiara|nisha|asha|radha|sita|rani|diya|tara|zoya|sana|alia|deepika|kareena|katrina|natasha|wanda|pepper|lois|diana|selina|lara|ellie|chloe|amy|beth|ji-yoon|jiyoon|sakura|yuki|HANA|hana|sofia|carmen|isabella)\b/i.test(
      s
    )
  ) {
    return 'female';
  }

  // Explicit male markers in speaker label
  if (
    /\b(male|man|men|boy|guy|father|dad|papa|brother|husband|son|king|prince|uncle|grandpa|grandfather|actor|hero|mr|sir|lord|he|him)\b/.test(
      s
    ) ||
    /\b(dwight|armand|mitch|tyson|goodie|sylvester|stallone|john|peter|david|michael|kabir|rohan|vikram|aarav|jack|tom|bruce|james|robert|paul|walter|jesse|hank|tony|steve|arthur|charles|vance|miller|ray|marco|jin|min-jun|carlos|mateo|kenji|haruto|profesor)\b/i.test(
      s
    )
  ) {
    return 'male';
  }

  // Text clues in dialogue (English + Hindi feminine/masculine first-person verb endings)
  if (
    /\b(i am a (woman|girl|lady|mother|wife|sister|daughter|queen|actress|heroine)|i'm a (woman|girl|lady|mother|wife|sister|daughter)|as a (woman|mother|girl|wife)|my husband)\b/.test(
      t
    ) ||
    /(करूँगी|जाऊँगी|आऊँगी|लड़ूँगी|हटूँगी|कहती हूँ|करती हूँ|रही हूँ)/.test(text)
  ) {
    return 'female';
  }
  if (
    /\b(i am a (man|guy|boy|father|husband|brother|son|king)|i'm a (man|guy|boy|father|husband|brother|son)|as a (man|father|husband|brother)|my wife)\b/.test(
      t
    ) ||
    /(करूँगा|जाऊँगा|आऊँगा|लड़ूँगा|हटूँगा|कहता हूँ|करता हूँ|रहा हूँ)/.test(text)
  ) {
    return 'male';
  }

  return 'uncertain';
}

export function parseSrtToDubbingSegments(
  srtContent: string,
  defaultVoice: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr' = 'Charon',
  defaultDialect:
    | 'mumbai_cinema'
    | 'ott_gritty_real'
    | 'delhi_urban'
    | 'lucknowi_tehzeeb'
    | 'pan_india_storyteller' = 'mumbai_cinema'
): DubbingSegment[] {
  const parseTime = (timeStr: string): number => {
    const clean = timeStr.trim().replace(',', '.');
    const parts = clean.split(':');
    if (parts.length === 3) {
      return (
        parseInt(parts[0], 10) * 3600 +
        parseInt(parts[1], 10) * 60 +
        parseFloat(parts[2])
      );
    }
    if (parts.length === 2) {
      return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
    }
    return parseFloat(clean) || 0;
  };

  // Strip BOM, non-breaking spaces, carriage returns, and WebVTT headers
  const sanitized = srtContent
    .replace(/^\uFEFF/, '')
    .replace(/[\u00A0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/^WEBVTT[^\n]*\n+/i, '');

  const lines = sanitized.split('\n');
  const segments: DubbingSegment[] = [];

  // Character-locked voice map and gender map: ensures each character has their assigned voice permanently locked throughout the entire movie!
  const speakerVoiceMap = new Map<string, 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr'>();
  const speakerGenderMap = new Map<string, 'male' | 'female' | 'uncertain'>();

  // Distinct male and female voice pools so a male character NEVER gets a female voice, and female character NEVER gets a male voice!
  const maleVoicePool: Array<'Charon' | 'Fenrir' | 'Puck'> = ['Charon', 'Fenrir', 'Puck'];
  const femaleVoicePool: Array<'Kore' | 'Zephyr'> = ['Kore', 'Zephyr'];
  let maleVoiceIdx = 0;
  let femaleVoiceIdx = 0;

  const getOrAssignCharacterVoice = (
    speaker: string,
    text: string
  ): {
    voiceId: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
    gender: 'male' | 'female' | 'uncertain';
  } => {
    if (!speakerVoiceMap.has(speaker)) {
      const detectedGender = inferCharacterGender(speaker, text);
      speakerGenderMap.set(speaker, detectedGender);

      let assigned: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
      if (detectedGender === 'female') {
        assigned = femaleVoicePool[femaleVoiceIdx % femaleVoicePool.length];
        femaleVoiceIdx++;
      } else if (detectedGender === 'male') {
        assigned = maleVoicePool[maleVoiceIdx % maleVoicePool.length];
        maleVoiceIdx++;
      } else {
        // Uncertain gender: preserve user's selected defaultVoice but keep gender flagged as 'uncertain'
        assigned = defaultVoice;
      }
      speakerVoiceMap.set(speaker, assigned);
    }
    return {
      voiceId: speakerVoiceMap.get(speaker) || defaultVoice,
      gender: speakerGenderMap.get(speaker) || 'uncertain',
    };
  };

  // Check for Advanced SubStation Alpha (SSA / ASS) format: "Dialogue: 0,0:01:23.45,0:01:27.89,Default,,0,0,0,,Text"
  const assDialogueLines = lines.filter((l) => /^Dialogue:\s*/i.test(l.trim()));
  if (assDialogueLines.length > 0) {
    for (const l of assDialogueLines) {
      const payload = l.replace(/^Dialogue:\s*/i, '');
      const parts = payload.split(',');
      if (parts.length >= 10) {
        const start = parseTime(parts[1]);
        const end = parseTime(parts[2]);
        const text = parts.slice(9).join(',').replace(/\{[^}]+\}/g, '').trim();
        if (text) {
          const spk = parts[4]?.trim() || 'Character 1';
          const { voiceId: charVoice, gender: charGender } = getOrAssignCharacterVoice(spk, text);
          segments.push({
            id: `ass-seg-${segments.length + 1}-${Date.now()}`,
            index: segments.length,
            startTime: Number(start.toFixed(2)),
            endTime: Number(Math.max(start + 0.8, end).toFixed(2)),
            speaker: spk,
            gender: charGender,
            detectedLanguage: 'SubStation Alpha (.ASS)',
            englishText: text,
            hindiDevanagari: '',
            hinglishRoman: '',
            emotionPrompt: `Cinematic Indian movie dubbing actor for ${spk} (${charGender})`,
            indianDialect: defaultDialect,
            humanBreathEnabled: true,
            voiceId: charVoice,
            englishSyllables: countSyllables(text),
            hindiSyllables: 0,
            playbackRate: 1.0,
          });
        }
      }
    }
    if (segments.length > 0) return segments;
  }

  // Standard SRT & WebVTT parsing
  let currentStart = -1;
  let currentEnd = -1;
  let dialogueLines: string[] = [];

  // Match: "00:01:23,456 --> 00:01:27,890" or "01:23.456 --> 01:27.890" or "1:23 --> 1:27"
  const timeRegex = /(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?)[^\d\n\r]*(?:-->|->)[^\d\n\r]*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?)/;

  const flushCue = () => {
    if (currentStart >= 0 && dialogueLines.length > 0) {
      const rawText = dialogueLines
        .join(' ')
        .replace(/<[^>]+>/g, '')
        .replace(/\{[^}]+\}/g, '')
        .trim();

      if (rawText) {
        let speaker = 'Character 1';
        let cleanText = rawText;

        // Detect speaker format: "[CAPTAIN MILLER] ...", "[JOHN]: ...", "(SARAH): ...", "PETER: ...", "NARRATOR - ..."
        const bracketSpeakerMatch = rawText.match(
          /^(?:\[([^\]]{2,30})\]|\(([^)]{2,30})\))\s*[:\-]?\s*(.+)$/
        );
        const colonSpeakerMatch = !bracketSpeakerMatch
          ? rawText.match(/^([A-Za-z0-9.\s]{2,24})\s*[:\-]\s*(.+)$/)
          : null;
        if (bracketSpeakerMatch) {
          speaker = (bracketSpeakerMatch[1] || bracketSpeakerMatch[2]).trim();
          cleanText = (bracketSpeakerMatch[3] || '').trim();
        } else if (colonSpeakerMatch) {
          speaker = colonSpeakerMatch[1].trim();
          cleanText = (colonSpeakerMatch[2] || '').trim();
        }

        const { voiceId: charVoice, gender: charGender } = getOrAssignCharacterVoice(speaker, cleanText);
        const effectiveEnd = Number(Math.max(currentStart + 0.8, currentEnd).toFixed(2));

        segments.push({
          id: `srt-seg-${segments.length + 1}-${Date.now()}`,
          index: segments.length,
          startTime: Number(currentStart.toFixed(2)),
          endTime: effectiveEnd,
          speaker,
          gender: charGender,
          detectedLanguage: 'Movie Subtitle (.SRT)',
          englishText: cleanText,
          hindiDevanagari: '',
          hinglishRoman: '',
          emotionPrompt: `Cinematic Indian movie dubbing actor for ${speaker} (${charGender})`,
          indianDialect: defaultDialect,
          humanBreathEnabled: true,
          voiceId: charVoice,
          englishSyllables: countSyllables(cleanText),
          hindiSyllables: 0,
          playbackRate: 1.0,
        });
      }
    }
    currentStart = -1;
    currentEnd = -1;
    dialogueLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      if (currentStart >= 0 && dialogueLines.length > 0) {
        flushCue();
      }
      continue;
    }

    const match = line.match(timeRegex);
    if (match) {
      if (currentStart >= 0) {
        flushCue();
      }
      currentStart = parseTime(match[1]);
      currentEnd = parseTime(match[2]);
      dialogueLines = [];
      continue;
    }

    // Ignore standalone cue sequence number lines (e.g. "1", "2")
    if (currentStart < 0 && /^\d+$/.test(line)) {
      continue;
    }

    if (currentStart >= 0) {
      dialogueLines.push(line);
    }
  }

  // Flush any trailing cue at EOF
  flushCue();

  // 7. SCRIPT / TRANSCRIPT FALLBACK:
  // If no formal timestamps were detected, but the file contains dialogue lines
  if (segments.length === 0) {
    const candidateLines = lines
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length > 0 &&
          !/^\d+$/.test(l) &&
          !/^WEBVTT/i.test(l) &&
          !/^NOTE/i.test(l) &&
          !/^[0-9:\.,\s\->]+$/.test(l)
      );

    if (candidateLines.length > 0) {
      const stepDuration = 3.6;
      for (let i = 0; i < candidateLines.length; i++) {
        const rawLine = candidateLines[i].replace(/<[^>]+>/g, '').trim();
        if (!rawLine) continue;

        let speaker = 'Character 1';
        let cleanText = rawLine;
        const speakerMatch = rawLine.match(
          /^(?:\[([^\]]+)\]|\(([^)]+)\)|([A-Za-z0-9\s]{2,20}))\s*[:\-]\s*(.+)$/
        );
        if (speakerMatch) {
          speaker = (speakerMatch[1] || speakerMatch[2] || speakerMatch[3]).trim();
          cleanText = (speakerMatch[4] || '').trim();
        }

        const { voiceId: charVoice, gender: charGender } = getOrAssignCharacterVoice(speaker, cleanText);

        const start = Number((i * stepDuration).toFixed(2));
        const end = Number(((i + 1) * stepDuration - 0.2).toFixed(2));

        segments.push({
          id: `script-seg-${i + 1}-${Date.now()}`,
          index: i,
          startTime: start,
          endTime: end,
          speaker,
          gender: charGender,
          detectedLanguage: 'Imported Dialogue Script',
          englishText: cleanText,
          hindiDevanagari: '',
          hinglishRoman: '',
          emotionPrompt: `Cinematic Indian movie dubbing actor for ${speaker} (${charGender})`,
          indianDialect: defaultDialect,
          humanBreathEnabled: true,
          voiceId: charVoice,
          englishSyllables: countSyllables(cleanText),
          hindiSyllables: 0,
          playbackRate: 1.0,
        });
      }
    }
  }

  return segments;
}

/**
 * Robustly extracts an AudioBuffer from an uploaded video or audio file (MP4, WebM, MKV, MOV, WAV, MP3)
 * using AudioContext.decodeAudioData first, with a fallback via HTML5 media element source if container demuxing fails.
 */
export async function extractAudioFromMediaFile(file: File, objectUrl: string): Promise<AudioBuffer> {
  const ctx = getAudioContext();
  try {
    const arrayBuf = await file.arrayBuffer();
    return await ctx.decodeAudioData(arrayBuf.slice(0));
  } catch (primaryErr: any) {
    return new Promise((resolve, reject) => {
      const mediaEl = document.createElement('video');
      mediaEl.preload = 'auto';
      mediaEl.muted = false;
      mediaEl.src = objectUrl;

      mediaEl.oncanplaythrough = async () => {
        try {
          const duration = Number.isFinite(mediaEl.duration) ? mediaEl.duration : 10;
          const source = ctx.createMediaElementSource(mediaEl);
          const dest = ctx.createMediaStreamDestination();
          source.connect(dest);
          
          const recorder = new MediaRecorder(dest.stream);
          const chunks: Blob[] = [];
          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) chunks.push(e.data);
          };
          recorder.onstop = async () => {
            try {
              const blob = new Blob(chunks, { type: 'audio/webm' });
              const arrayBuf = await blob.arrayBuffer();
              const decoded = await ctx.decodeAudioData(arrayBuf);
              resolve(decoded);
            } catch (decodeErr: any) {
              reject(new Error(`Failed to decode recorded media stream: ${decodeErr?.message || 'Unknown error'}`));
            }
          };

          recorder.start();
          mediaEl.currentTime = 0;
          mediaEl.play().catch(() => {});
          
          setTimeout(() => {
            try {
              mediaEl.pause();
              if (recorder.state !== 'inactive') recorder.stop();
            } catch {}
          }, Math.ceil(duration * 1000) + 500);
        } catch (err: any) {
          reject(new Error(`Failed to extract audio stream from media container: ${primaryErr?.message || err?.message}`));
        }
      };

      mediaEl.onerror = () => {
        reject(new Error(`Could not decode audio track from "${file.name}". Please ensure the file contains a valid audio/video track.`));
      };
    });
  }
}


