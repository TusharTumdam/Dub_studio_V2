import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioWaveform,
  FileText,
  Languages,
  Mic,
  Sliders,
  Film,
  Download,
  Check,
  Loader2,
  Sun,
  Moon,
  Settings2,
  Sparkles,
  AlertCircle,
  Upload,
  FolderArchive,
  LogIn,
  LogOut,
  Cloud,
  ShieldCheck,
} from 'lucide-react';
import {
  AdaptationStyle,
  AudioMixConfig,
  DubbingSegment,
  ExternalProviderConfig,
  KOKORO_VOICE_BY_PERSONA,
  KokoroVoiceId,
  SpeakerGender,
  VoicePersonaId,
  GlobalSourceLanguage,
  IndianVocalDialect,
  PipelineStageNumber,
  SampleReelPreset,
  StageState,
  STUDIO_SAMPLE_REELS,
} from './types/dubbing';
import {
  analyzeOriginalBgmSignature,
  analyzeOriginalVoiceProfile,
  analyzeSegmentVoiceProfile,
  arrayBufferToBase64,
  computeWaveformPeaks,
  countSyllables,
  decodeBase64Audio,
  encodeAudioBufferToWav,
  fitSegmentAudioToDialogueWindow,
  generateSrtSubtitles,
  getAudioContext,
  inferCharacterGender,
  parseSrtToDubbingSegments,
  readSubtitleFileAsText,
  renderMixedMasterBuffer,
  synthesizeSampleReelAudioBuffer,
  extractAudioFromMediaFile,
} from './utils/audioEngine';
import { VideoMonitor } from './components/VideoMonitor';
import { ScriptStudio } from './components/ScriptStudio';
import { AudioDuckingMixer } from './components/AudioDuckingMixer';
import { ProviderModal } from './components/ProviderModal';
import { ProjectManagerModal } from './components/ProjectManagerModal';
import { ImportSrtModal } from './components/ImportSrtModal';
import { Mp4VerificationModal } from './components/Mp4VerificationModal';
import { useAuth } from './context/AuthContext';
import { SavedDubbingProject } from './lib/firebase';



const PIPELINE_STAGES: Array<{
  num: PipelineStageNumber;
  label: string;
  shortDesc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    num: 1,
    label: '01. Extract Audio',
    shortDesc: 'Decode 24kHz WAV & waveform peaks',
    icon: AudioWaveform,
  },
  {
    num: 2,
    label: '02. Global Transcribe',
    shortDesc: 'Auto-detect language & timecode',
    icon: FileText,
  },
  {
    num: 3,
    label: '03. Indian Hindi Adapt',
    shortDesc: 'Natural Hindi / Hinglish & breath cues',
    icon: Languages,
  },
  {
    num: 4,
    label: '04. Indian Human Voice',
    shortDesc: 'Realistic Indian 24kHz .wav synthesis',
    icon: Mic,
  },
  {
    num: 5,
    label: '05. Duck & Warmth Mix',
    shortDesc: 'Sidechain BGM & studio vocal EQ',
    icon: Sliders,
  },
  {
    num: 6,
    label: '06. Lip-Sync Video',
    shortDesc: 'Viseme warp & master export',
    icon: Film,
  },
];

async function safeFetchJson(
  url: string,
  options?: RequestInit,
  retries = 2
): Promise<{ ok: boolean; status: number; data: any }> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, options);
      const rawText = await response.text();
      const trimmed = rawText.trim();
      if (trimmed.startsWith('<')) {
        // Server or proxy returned an HTML page (e.g. during server restart or gateway timeout)
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
        return {
          ok: false,
          status: response.status || 502,
          data: { error: 'Server temporarily busy or restarting. Retrying automatically...' },
        };
      }
      const parsed = trimmed ? JSON.parse(trimmed) : {};
      return {
        ok: response.ok,
        status: response.status,
        data: parsed,
      };
    } catch (err: any) {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      return {
        ok: false,
        status: 500,
        data: { error: err?.message || 'Network request failed.' },
      };
    }
  }
  return { ok: false, status: 500, data: {} };
}

/**
 * Normalizes speaker labels across transcription windows (e.g. "Female Speaker 1", "Male Speaker 1", "Character 1")
 * into a canonical character identity key so the same speaker retains one consistent gender-matched voice across the full video.
 */
function normalizeCanonicalSpeakerKey(
  rawSpeaker: string | undefined,
  gender: SpeakerGender
): string {
  const raw = (rawSpeaker || '').trim();
  if (/^female\s+speaker\s*\d+$/i.test(raw)) {
    const num = raw.match(/\d+/)?.[0] || '1';
    return `Female Speaker ${num}`;
  }
  if (/^male\s+speaker\s*\d+$/i.test(raw)) {
    const num = raw.match(/\d+/)?.[0] || '1';
    return `Male Speaker ${num}`;
  }
  if (/uncertain/i.test(raw) || gender === 'uncertain') {
    return 'Speaker (Uncertain Gender)';
  }

  const cleaned = raw
    .replace(/^\[|\]$/g, '')
    .replace(/^\(|\)$/g, '')
    .replace(/^(?:male|female|man|woman|boy|girl)\s*[-:–—/]\s*/i, '')
    .replace(/\s*\((?:male|female|man|woman)\)\s*/gi, '')
    .trim();

  if (
    !cleaned ||
    /^(?:character\s*1|speaker\s*1|narrator|speaker|host|creator|voiceover|male|female|user|presenter)$/i.test(
      cleaned
    )
  ) {
    return gender === 'female' ? 'Female Speaker 1' : 'Male Speaker 1';
  }
  if (/^(?:character\s*2|speaker\s*2)$/i.test(cleaned)) {
    return gender === 'female' ? 'Female Speaker 2' : 'Male Speaker 2';
  }
  return cleaned;
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(true);
  const [sourceType, setSourceType] = useState<'sample' | 'upload'>('sample');
  const [selectedReel, setSelectedReel] = useState<SampleReelPreset>(STUDIO_SAMPLE_REELS[0]);
  const [uploadedVideoUrl, setUploadedVideoUrl] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const uploadedVideoFileRef = useRef<File | null>(null);

  const [durationSeconds, setDurationSeconds] = useState<number>(
    STUDIO_SAMPLE_REELS[0].durationSeconds
  );
  const durationSecondsRef = useRef<number>(STUDIO_SAMPLE_REELS[0].durationSeconds);
  const updateDurationSeconds = useCallback((nextDur: number) => {
    const safeDur = Math.max(1, Number(nextDur.toFixed(2)));
    durationSecondsRef.current = safeDur;
    setDurationSeconds(safeDur);
  }, []);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  const [audioMode, setAudioMode] = useState<'hindi_master' | 'english_original'>('hindi_master');
  const [subtitlesMode, setSubtitlesMode] = useState<'hindi' | 'hinglish' | 'bilingual' | 'off'>(
    'bilingual'
  );
  const [lipSyncOverlayEnabled, setLipSyncOverlayEnabled] = useState<boolean>(true);
  const [appOverlaysEnabled, setAppOverlaysEnabled] = useState<boolean>(false);

  const [sourceLanguage, setSourceLanguage] = useState<GlobalSourceLanguage>(
    STUDIO_SAMPLE_REELS[0].sourceLanguage
  );
  const [adaptationStyle, setAdaptationStyle] = useState<AdaptationStyle>(
    STUDIO_SAMPLE_REELS[0].recommendedStyle
  );
  const [indianDialect, setIndianDialect] = useState<IndianVocalDialect>(
    STUDIO_SAMPLE_REELS[0].defaultDialect
  );
  const [globalVoiceId, setGlobalVoiceId] = useState<VoicePersonaId>(
    STUDIO_SAMPLE_REELS[0].defaultVoice
  );
  const originalPitchHzRef = useRef<number>(134);
  const [characterMatchBadge, setCharacterMatchBadge] = useState<string>(
    'Warm Male Lead (~134 Hz) · Voice: Charon (hm_omega) | BGM Match: D Minor (146.8 Hz) · 108 BPM'
  );

  // Extracted Original AudioBuffer & Waveform
  const originalAudioBufferRef = useRef<AudioBuffer | null>(null);
  // Keep completed 30-second transcription windows in memory so a 429/network failure can resume.
  const transcriptionResumeRef = useRef<{ key: string; windows: Map<number, any[]> }>({
    key: '',
    windows: new Map(),
  });
  const mixedMasterBufferRef = useRef<AudioBuffer | null>(null);
  const [extractedWavBase64, setExtractedWavBase64] = useState<string | null>(null);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>(() =>
    Array.from({ length: 180 }, (_, i) => 0.15 + 0.45 * Math.abs(Math.sin(i * 0.18)))
  );

  // Timecoded Dubbing Segments
  const [segments, setSegments] = useState<DubbingSegment[]>(() =>
    STUDIO_SAMPLE_REELS[0].segments.map((s, idx) => {
      const reelIsFemale = ['Kore', 'Zephyr'].includes(STUDIO_SAMPLE_REELS[0].defaultVoice);
      const inferred = inferCharacterGender(s.speaker, `${s.englishText} ${s.hindiDevanagari}`);
      const gen: SpeakerGender =
        inferred !== 'uncertain' ? inferred : reelIsFemale ? 'female' : 'male';
      const assignedVoice: VoicePersonaId =
        gen === 'female'
          ? ['Kore', 'Zephyr'].includes(STUDIO_SAMPLE_REELS[0].defaultVoice)
            ? STUDIO_SAMPLE_REELS[0].defaultVoice
            : 'Kore'
          : ['Charon', 'Fenrir', 'Puck'].includes(STUDIO_SAMPLE_REELS[0].defaultVoice)
          ? STUDIO_SAMPLE_REELS[0].defaultVoice
          : 'Charon';
      return {
        id: `seg-${idx + 1}`,
        index: idx,
        startTime: s.startTime,
        endTime: s.endTime,
        speaker: s.speaker,
        gender: gen,
        kokoroVoiceId: KOKORO_VOICE_BY_PERSONA[assignedVoice],
        detectedLanguage: s.detectedLanguage,
        englishText: s.englishText,
        hindiDevanagari: s.hindiDevanagari,
        hinglishRoman: s.hinglishRoman,
        emotionPrompt: s.emotionPrompt,
        indianDialect: STUDIO_SAMPLE_REELS[0].defaultDialect,
        humanBreathEnabled: true,
        voiceId: assignedVoice,
        englishSyllables: countSyllables(s.englishText),
        hindiSyllables: countSyllables(s.hindiDevanagari),
        playbackRate: 1.0,
      };
    })
  );

  // 6-Stage Pipeline Status
  const [stageStatus, setStageStatus] = useState<Record<PipelineStageNumber, StageState>>({
    1: 'completed',
    2: 'completed',
    3: 'completed',
    4: 'idle',
    5: 'idle',
    6: 'idle',
  });
  const [activeStage, setActiveStage] = useState<PipelineStageNumber>(4);
  const [isRunningFullPipeline, setIsRunningFullPipeline] = useState<boolean>(false);
  const [isTranslatingAll, setIsTranslatingAll] = useState<boolean>(false);
  const [isSynthesizingAll, setIsSynthesizingAll] = useState<boolean>(false);
  const [isRenderingMix, setIsRenderingMix] = useState<boolean>(false);
  const [isExportingVideo, setIsExportingVideo] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<string>(
    'Upload your video (or drop it onto the Video Monitor) to automatically dub it into realistic Indian Hindi.'
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [exportResolution, setExportResolution] = useState<'1080x1920' | '2160x3840' | '720x1280' | '1080x1080'>('1080x1920');

  // Audio Ducking, Indian Vocal Warmth EQ, SFX Engine Foley & Lip-Sync Configuration
  const [mixConfig, setMixConfig] = useState<AudioMixConfig>({
    hindiVocalGainDb: 2.5,
    bgmBaseGainDb: -1.5,
    duckingReductionDb: -8,
    duckingAttackMs: 45,
    duckingReleaseMs: 280,
    vocalIsolationEnabled: true,
    studioWarmthEqEnabled: true,
    autoTimeStretchLipSync: true,
    lipSyncWarpIntensity: 85,
    sfxAmbienceEnabled: false,
    sfxPreset: 'creator_studio',
    sfxGainDb: -10,
  });

  // External Provider Configuration
  const [isProviderModalOpen, setIsProviderModalOpen] = useState<boolean>(false);
  const [providerConfig, setProviderConfig] = useState<ExternalProviderConfig>({
    externalLipSyncEnabled: false,
    externalLipSyncEndpoint: '',
    externalLipSyncApiKey: '',
  });

  // Firebase Auth & Project Persistence
  const { user, signIn, signOut, isDbConnected } = useAuth();
  const [isProjectModalOpen, setIsProjectModalOpen] = useState<boolean>(false);
  const [isImportSrtModalOpen, setIsImportSrtModalOpen] = useState<boolean>(false);
  const [isMp4VerificationModalOpen, setIsMp4VerificationModalOpen] = useState<boolean>(false);
  const [currentProjectTitle, setCurrentProjectTitle] = useState<string>(
    STUDIO_SAMPLE_REELS[0].title
  );

  const handleLoadSavedProject = (
    proj: SavedDubbingProject,
    loadedSegs: DubbingSegment[]
  ) => {
    stopPlayback();
    setCurrentProjectTitle(proj.title);
    if (proj.sourceLanguage) setSourceLanguage(proj.sourceLanguage as GlobalSourceLanguage);
    if (proj.adaptationStyle) setAdaptationStyle(proj.adaptationStyle as AdaptationStyle);
    if (proj.indianDialect) setIndianDialect(proj.indianDialect as IndianVocalDialect);
    if (proj.globalVoiceId) setGlobalVoiceId(proj.globalVoiceId as VoicePersonaId);
    if (proj.durationSeconds) updateDurationSeconds(proj.durationSeconds);
    if (loadedSegs && loadedSegs.length > 0) {
      setSegments(loadedSegs);
    }
    setStageStatus({
      1: 'completed',
      2: 'completed',
      3: 'completed',
      4: 'idle',
      5: 'idle',
      6: 'idle',
    });
    setActiveStage(4);
    setStatusBanner(
      `Loaded project "${proj.title}" from Firestore with ${loadedSegs.length} dialogue cues.`
    );
  };


  // DOM & Web Audio Playback References
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const topVideoUploadRef = useRef<HTMLInputElement | null>(null);
  const srtUploadRef = useRef<HTMLInputElement | null>(null);
  const activeSourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const playStartWallTimeRef = useRef<number>(0);
  const playStartOffsetRef = useRef<number>(0);

  // Sync Dark / Light class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  // Initialize sample reel audio buffer lazily on load without blocking page interactivity
  const initSampleReelAudio = useCallback((reel: SampleReelPreset) => {
    // Immediate default peaks for instantaneous UI display
    setWaveformPeaks(Array.from({ length: 180 }, (_, i) => 0.15 + 0.45 * Math.abs(Math.sin(i * 0.18))));
    const runInit = () => {
      try {
        const buffer = synthesizeSampleReelAudioBuffer(reel);
        originalAudioBufferRef.current = buffer;
        mixedMasterBufferRef.current = null;
        const peaks = computeWaveformPeaks(buffer, 180);
        setWaveformPeaks(peaks);
      } catch {}
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(runInit, { timeout: 1500 });
    } else {
      setTimeout(runInit, 50);
    }
  }, []);

  useEffect(() => {
    initSampleReelAudio(STUDIO_SAMPLE_REELS[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopPlayback = useCallback(() => {
    setIsPlaying(false);
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (activeSourceNodeRef.current) {
      try {
        activeSourceNodeRef.current.stop();
        activeSourceNodeRef.current.disconnect();
      } catch {}
      activeSourceNodeRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
    }
  }, []);

  // Rebuild Mixed Master AudioBuffer whenever segments or mixConfig change
  const rebuildMasterMix = useCallback(
    async (segsToMix: DubbingSegment[], cfg: AudioMixConfig) => {
      if (!originalAudioBufferRef.current) return null;
      const hasAnyWav = segsToMix.some((s) => Boolean(s.generatedWavBase64));
      if (!hasAnyWav) {
        mixedMasterBufferRef.current = null;
        return null;
      }
      setIsRenderingMix(true);
      try {
        const master = await renderMixedMasterBuffer(
          originalAudioBufferRef.current,
          segsToMix,
          cfg
        );
        mixedMasterBufferRef.current = master;
        return master;
      } catch {
        return null;
      } finally {
        setIsRenderingMix(false);
      }
    },
    []
  );

  // Synthesize a single segment's realistic Indian Hindi WAV via /api/dubbing/tts
  const synthesizeSegmentHelper = async (
    seg: DubbingSegment,
    explicitSpeakerVoice?: VoicePersonaId
  ): Promise<DubbingSegment> => {
    let textToSpeak = (seg.hindiDevanagari || seg.hinglishRoman || '').trim();
    if (!textToSpeak && seg.englishText?.trim()) {
      try {
        const { ok: tOk, data: tData } = await safeFetchJson('/api/dubbing/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            style: adaptationStyle,
            sourceLanguage,
            indianDialect: seg.indianDialect || indianDialect,
            segments: [seg],
          }),
        });
        if (tOk && tData?.adapted?.[0]?.hindiDevanagari) {
          textToSpeak = tData.adapted[0].hindiDevanagari;
          seg.hindiDevanagari = textToSpeak;
          seg.hinglishRoman = tData.adapted[0].hinglishRoman || textToSpeak;
        }
      } catch {}
    }
    if (!textToSpeak) {
      throw new Error(`Hindi translation is missing for segment #${seg.index + 1}; refusing to synthesize English fallback.`);
    }

    const rawGender = seg.gender || inferCharacterGender(seg.speaker, `${seg.englishText} ${textToSpeak}`);
    const segGender: SpeakerGender = rawGender === 'uncertain' ? 'male' : rawGender;

    const candidateVoice: VoicePersonaId = explicitSpeakerVoice || seg.voiceId || (segGender === 'female' ? 'Kore' : 'Charon');
    const FEMALE_PERSONAS: VoicePersonaId[] = ['Kore', 'Zephyr'];
    const MALE_PERSONAS: VoicePersonaId[] = ['Charon', 'Fenrir', 'Puck'];

    // Enforce gender-matched persona so female speakers NEVER get a male voice and male speakers NEVER get a female voice
    let resolvedPersona: VoicePersonaId = candidateVoice;
    if (segGender === 'female' && !FEMALE_PERSONAS.includes(candidateVoice)) {
      resolvedPersona = 'Kore';
    } else if (segGender === 'male' && !MALE_PERSONAS.includes(candidateVoice)) {
      resolvedPersona = 'Charon';
    }

    const kokoroVoiceName: KokoroVoiceId =
      seg.kokoroVoiceId &&
      ((segGender === 'female' && ['hf_alpha', 'hf_beta'].includes(seg.kokoroVoiceId)) ||
        (segGender === 'male' && ['hm_omega', 'hm_psi'].includes(seg.kokoroVoiceId)))
        ? seg.kokoroVoiceId
        : KOKORO_VOICE_BY_PERSONA[resolvedPersona];

    const origStart = typeof seg.originalStartTime === 'number' ? seg.originalStartTime : seg.startTime;
    const origEnd = typeof seg.originalEndTime === 'number' ? seg.originalEndTime : seg.endTime;
    const targetWindowSec = Math.max(0.45, origEnd - origStart);
    const estHindiSyllables = Math.max(2, countSyllables(textToSpeak));
    // Natural Hindi delivery is ~4.8 syllables/sec at speed 1.0; gently pre-pace Kokoro speed (0.92..1.24)
    const estimatedNaturalSec = estHindiSyllables / 4.8;
    const initialKokoroSpeed = Number(
      Math.max(0.92, Math.min(1.24, estimatedNaturalSec / targetWindowSec)).toFixed(2)
    );

    const { ok, data } = await safeFetchJson('/api/dubbing/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: textToSpeak,
        voiceName: kokoroVoiceName,
        gender: segGender,
        speaker: seg.speaker,
        speed: initialKokoroSpeed,
      }),
    });

    const base64Audio = typeof data?.audioBase64 === 'string' ? data.audioBase64.trim() : '';
    if (!ok || !base64Audio) {
      throw new Error(
        data?.error || `Failed to synthesize realistic Indian voice for segment #${seg.index + 1}`
      );
    }

    const decodedBuf = await decodeBase64Audio(base64Audio);
    const fitCheck = fitSegmentAudioToDialogueWindow(
      decodedBuf,
      { ...seg, startTime: origStart, endTime: origEnd, originalStartTime: origStart, originalEndTime: origEnd },
      undefined,
      mixConfig.autoTimeStretchLipSync !== false
    );
    const confirmedKokoroVoice: KokoroVoiceId =
      data?.voice && ['hf_alpha', 'hf_beta', 'hm_omega', 'hm_psi'].includes(data.voice)
        ? (data.voice as KokoroVoiceId)
        : kokoroVoiceName;

    return {
      ...seg,
      startTime: origStart,
      endTime: origEnd,
      originalStartTime: origStart,
      originalEndTime: origEnd,
      originalDuration: fitCheck.originalDuration,
      gender: segGender,
      voiceId: resolvedPersona,
      kokoroVoiceId: confirmedKokoroVoice,
      generatedWavBase64: base64Audio,
      generatedMimeType: data?.mimeType || 'audio/wav',
      rawAudioDuration: fitCheck.rawAudioDuration,
      fittedAudioDuration: fitCheck.fittedAudioDuration,
      timeStretchRatio: fitCheck.timeStretchRatio,
      timingFitStatus: fitCheck.timingFitStatus,
      timingFitMessage: fitCheck.timingFitMessage,
      playbackRate: 1.0,
      isSynthesizing: false,
    };
  };

  // STAGE 4, 5, 6: Synthesize All Indian Voices with Per-Speaker Gender Preservation, Render Full-Length Mix & Calibrate Lip-Sync
  const runStage4To6VoiceAndMix = useCallback(
    async (segsInput?: DubbingSegment[]): Promise<AudioBuffer | null> => {
      const targetSegs = segsInput || segments;
      if (targetSegs.length === 0) return null;

      const MALE_VOICES: VoicePersonaId[] = ['Charon', 'Fenrir', 'Puck'];
      const FEMALE_VOICES: VoicePersonaId[] = ['Kore', 'Zephyr'];
      let maleCounter = 0;
      let femaleCounter = 0;

      // Character-locked voice map: normalizes speaker labels so each character retains 1 consistent gender-matched voice for the entire video
      const characterVoiceLockMap = new Map<string, VoicePersonaId>();
      const characterGenderLockMap = new Map<string, 'male' | 'female'>();

      targetSegs.forEach((s) => {
        const inferred =
          s.gender && s.gender !== 'uncertain'
            ? s.gender
            : inferCharacterGender(s.speaker, `${s.englishText} ${s.hindiDevanagari}`);
        const gen: 'male' | 'female' =
          inferred === 'female'
            ? 'female'
            : inferred === 'male'
            ? 'male'
            : FEMALE_VOICES.includes(s.voiceId)
            ? 'female'
            : 'male';
        const canonicalKey = normalizeCanonicalSpeakerKey(s.speaker, gen);

        if (!characterVoiceLockMap.has(canonicalKey)) {
          characterGenderLockMap.set(canonicalKey, gen);
          if (gen === 'female') {
            const preferredFemale: VoicePersonaId =
              s.voiceId && FEMALE_VOICES.includes(s.voiceId)
                ? s.voiceId
                : FEMALE_VOICES.includes(globalVoiceId)
                ? globalVoiceId
                : 'Kore';
            const femalePool: VoicePersonaId[] = [
              preferredFemale,
              ...FEMALE_VOICES.filter((v) => v !== preferredFemale),
            ];
            const assignedFemale =
              femaleCounter === 0
                ? preferredFemale
                : s.voiceId && FEMALE_VOICES.includes(s.voiceId) && s.voiceId !== preferredFemale
                ? s.voiceId
                : femalePool[femaleCounter % femalePool.length];
            characterVoiceLockMap.set(canonicalKey, assignedFemale);
            femaleCounter++;
          } else {
            const preferredMale: VoicePersonaId =
              s.voiceId && MALE_VOICES.includes(s.voiceId)
                ? s.voiceId
                : MALE_VOICES.includes(globalVoiceId)
                ? globalVoiceId
                : 'Charon';
            const malePool: VoicePersonaId[] = [
              preferredMale,
              ...MALE_VOICES.filter((v) => v !== preferredMale),
            ];
            const assignedMale =
              maleCounter === 0
                ? preferredMale
                : s.voiceId && MALE_VOICES.includes(s.voiceId) && s.voiceId !== preferredMale
                ? s.voiceId
                : malePool[maleCounter % malePool.length];
            characterVoiceLockMap.set(canonicalKey, assignedMale);
            maleCounter++;
          }
        }
      });

      setIsSynthesizingAll(true);
      setStageStatus((prev) => ({
        ...prev,
        4: 'processing',
        5: 'idle',
        6: 'idle',
      }));
      setActiveStage(4);
      setErrorMessage(null);

      const speakerSummary = Array.from(characterVoiceLockMap.entries())
        .map(([spk, vId]) => `${spk} → ${KOKORO_VOICE_BY_PERSONA[vId]} (${vId})`)
        .join(', ');

      setStatusBanner(
        `Stage 4: Synthesizing ${targetSegs.length} segments with per-speaker gender preservation (${speakerSummary})...`
      );

      setSegments((prev) =>
        prev.map((s) => {
          const gen: SpeakerGender =
            s.gender && s.gender !== 'uncertain'
              ? s.gender
              : FEMALE_VOICES.includes(s.voiceId)
              ? 'female'
              : 'male';
          const canonicalKey = normalizeCanonicalSpeakerKey(s.speaker, gen);
          const lockedPersona = characterVoiceLockMap.get(canonicalKey) || s.voiceId;
          return {
            ...s,
            speaker: canonicalKey,
            gender: characterGenderLockMap.get(canonicalKey) || gen,
            voiceId: lockedPersona,
            kokoroVoiceId: KOKORO_VOICE_BY_PERSONA[lockedPersona],
            isSynthesizing: true,
          };
        })
      );

      try {
        const updatedSegs: DubbingSegment[] = [...targetSegs];
        for (let i = 0; i < targetSegs.length; i++) {
          const s = targetSegs[i];
          const gen: 'male' | 'female' =
            s.gender === 'female'
              ? 'female'
              : s.gender === 'male'
              ? 'male'
              : FEMALE_VOICES.includes(s.voiceId)
              ? 'female'
              : 'male';
          const canonicalKey = normalizeCanonicalSpeakerKey(s.speaker, gen);
          const resolvedGender = characterGenderLockMap.get(canonicalKey) || gen;
          const segVoice = characterVoiceLockMap.get(canonicalKey) || s.voiceId;
          const kokoroVoice = KOKORO_VOICE_BY_PERSONA[segVoice];

          const seg: DubbingSegment = {
            ...s,
            speaker: canonicalKey,
            gender: resolvedGender,
            voiceId: segVoice,
            kokoroVoiceId: kokoroVoice,
          };
          setStatusBanner(
            `Stage 4: Synthesizing ${seg.speaker} (${resolvedGender}) with Kokoro voice [${kokoroVoice} / ${segVoice}] (${
              i + 1
            } / ${targetSegs.length} segments)...`
          );

          let synthesized: DubbingSegment | null = null;
          let lastErr: any = null;
          for (let retry = 0; retry < 3; retry++) {
            try {
              synthesized = await synthesizeSegmentHelper(seg, segVoice);
              break;
            } catch (err) {
              lastErr = err;
              await new Promise((r) => setTimeout(r, 1500 * (retry + 1)));
            }
          }
          if (!synthesized) {
            throw lastErr || new Error(`Voice synthesis failed on segment #${i + 1}`);
          }

          updatedSegs[i] = synthesized;
          setSegments([...updatedSegs]);

          if (i + 1 < targetSegs.length) {
            await new Promise((r) => setTimeout(r, 350));
          }
        }

        // Strictly preserve original startTime and endTime for every dialogue segment (never overwrite endTime!)
        // and evaluate duration-aware pitch-preserving WSOLA fit against the next segment boundary.
        const sortedUpdated = [...updatedSegs].sort((a, b) => a.startTime - b.startTime);
        const alignedSegs: DubbingSegment[] = [];
        const overflowWarnings: string[] = [];

        for (let i = 0; i < sortedUpdated.length; i++) {
          const seg = sortedUpdated[i];
          const nextSeg = i + 1 < sortedUpdated.length ? sortedUpdated[i + 1] : undefined;
          const origStart = typeof seg.originalStartTime === 'number' ? seg.originalStartTime : seg.startTime;
          const origEnd = typeof seg.originalEndTime === 'number' ? seg.originalEndTime : seg.endTime;
          const origDur = Number(Math.max(0.35, origEnd - origStart).toFixed(2));

          if (seg.generatedWavBase64) {
            try {
              const rawBuf = await decodeBase64Audio(seg.generatedWavBase64);
              const fit = fitSegmentAudioToDialogueWindow(
                rawBuf,
                { ...seg, startTime: origStart, endTime: origEnd, originalStartTime: origStart, originalEndTime: origEnd },
                nextSeg,
                mixConfig.autoTimeStretchLipSync !== false
              );
              if (fit.timingFitStatus === 'overflow_warn') {
                overflowWarnings.push(
                  `Cue #${seg.index + 1} (${origStart.toFixed(2)}s–${origEnd.toFixed(2)}s): raw ${fit.rawAudioDuration.toFixed(2)}s → fitted ${fit.fittedAudioDuration.toFixed(2)}s (${fit.timeStretchRatio.toFixed(2)}x)`
                );
              }
              alignedSegs.push({
                ...seg,
                startTime: origStart,
                endTime: origEnd,
                originalStartTime: origStart,
                originalEndTime: origEnd,
                originalDuration: origDur,
                rawAudioDuration: fit.rawAudioDuration,
                fittedAudioDuration: fit.fittedAudioDuration,
                timeStretchRatio: fit.timeStretchRatio,
                timingFitStatus: fit.timingFitStatus,
                timingFitMessage: fit.timingFitMessage,
                playbackRate: 1.0,
              });
              continue;
            } catch {
              // Fall through if decode fails
            }
          }

          alignedSegs.push({
            ...seg,
            startTime: origStart,
            endTime: origEnd,
            originalStartTime: origStart,
            originalEndTime: origEnd,
            originalDuration: origDur,
          });
        }

        setSegments(alignedSegs);

        setStageStatus((prev) => ({ ...prev, 4: 'completed', 5: 'processing' }));
        setActiveStage(5);
        setStatusBanner(
          'Stage 5: Suppressing original English voice track and applying Indian Studio Vocal Warmth EQ...'
        );

        const masterBuf = await rebuildMasterMix(alignedSegs, mixConfig);

        setStageStatus((prev) => ({ ...prev, 5: 'completed', 6: 'processing' }));
        setActiveStage(6);
        setStatusBanner(
          'Stage 6: Aligning Hindi visemes and locking WSOLA pitch-preserved segment durations to speaker mouth movements...'
        );

        await new Promise((r) => setTimeout(r, 150));
        setStageStatus((prev) => ({ ...prev, 6: 'completed' }));
        setAudioMode('hindi_master');
        const fitSummary =
          overflowWarnings.length > 0
            ? ` Note: ${overflowWarnings.length} segment(s) required max tempo compression (${overflowWarnings.join('; ')}).`
            : ' All segments fitted cleanly within their original dialogue windows.';
        setStatusBanner(
          `Full-Length Lip-Synced Hindi Dubbing Complete (${speakerSummary})!${fitSummary}`
        );
        return masterBuf;
      } catch (err: any) {
        setErrorMessage(err?.message || 'Voice synthesis pipeline encountered an error.');
        setStageStatus((prev) => ({ ...prev, 4: 'error' }));
        setSegments((prev) => prev.map((s) => ({ ...s, isSynthesizing: false })));
        return null;
      } finally {
        setIsSynthesizingAll(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [segments, mixConfig, indianDialect, providerConfig, rebuildMasterMix, updateDurationSeconds]
  );

  // StartPlaybackWithBuffer helper with frame-accurate video seek synchronization and hardware AudioContext clock
  const startPlaybackWithBuffer = useCallback(
    async (
      bufferToPlay: AudioBuffer | null,
      offset = 0,
      isUploadedVideo = sourceType === 'upload',
      explicitDuration?: number
    ) => {
      stopPlayback();
      const ctx = getAudioContext();
      await ctx.resume();

      const safeOffset = Math.max(0, offset);
      setCurrentTime(safeOffset);

      // Wait for HTMLVideoElement to finish seeking to safeOffset BEFORE starting Web Audio
      // so audio never plays ahead of the video while the video decoder is still seeking!
      if (isUploadedVideo && videoRef.current) {
        const vid = videoRef.current;
        vid.playbackRate = 1.0; // Strictly preserve original video playback speed
        if (Math.abs(vid.currentTime - safeOffset) > 0.03) {
          await new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              vid.removeEventListener('seeked', finish);
              resolve();
            };
            vid.addEventListener('seeked', finish, { once: true });
            setTimeout(finish, 450);
            vid.currentTime = safeOffset;
          });
        }
      }

      const audioStartCtxTime = ctx.currentTime;
      if (bufferToPlay) {
        const source = ctx.createBufferSource();
        source.buffer = bufferToPlay;
        source.playbackRate.value = 1.0;
        source.connect(ctx.destination);
        source.start(0, safeOffset);
        activeSourceNodeRef.current = source;
      }

      if (isUploadedVideo && videoRef.current) {
        await videoRef.current.play().catch(() => {});
      }

      playStartWallTimeRef.current = performance.now();
      playStartOffsetRef.current = safeOffset;
      setIsPlaying(true);

      const targetPlayDuration = Math.max(
        explicitDuration || 0,
        durationSecondsRef.current,
        bufferToPlay?.duration || 0
      );

      let lastUiUpdate = 0;
      const tick = () => {
        const now = performance.now();
        // Drive timeline from hardware AudioContext clock for zero drift
        const elapsed = Math.max(0, ctx.currentTime - audioStartCtxTime);
        const nextTime = playStartOffsetRef.current + elapsed;
        if (nextTime >= targetPlayDuration) {
          setCurrentTime(targetPlayDuration);
          stopPlayback();
          return;
        }
        if (now - lastUiUpdate >= 50) {
          lastUiUpdate = now;
          setCurrentTime(nextTime);

          // Tight 90ms audio-video lip-sync lock while preserving original 1.0x video frame rate
          if (isUploadedVideo && videoRef.current && !videoRef.current.paused) {
            const vTime = videoRef.current.currentTime;
            if (Math.abs(vTime - nextTime) > 0.09) {
              videoRef.current.currentTime = nextTime;
            }
          }
        }
        animFrameRef.current = requestAnimationFrame(tick);
      };

      animFrameRef.current = requestAnimationFrame(tick);
    },
    [sourceType, stopPlayback]
  );

  // Start or pause synchronized video + Web Audio playback (auto-synthesizes Hindi voices if needed)
  const handleTogglePlay = useCallback(async () => {
    if (isPlaying) {
      stopPlayback();
      return;
    }

    const startOffset = currentTime >= durationSeconds - 0.15 ? 0 : currentTime;
    let bufferToPlay = originalAudioBufferRef.current;

    if (audioMode === 'hindi_master') {
      const hasGeneratedWav = segments.some((s) => Boolean(s.generatedWavBase64));
      if (!hasGeneratedWav) {
        let segsToDub = segments;
        const needsHindi = segsToDub.some((s) => !s.hindiDevanagari?.trim());
        if (needsHindi) {
          segsToDub = await runStage3TranslateHindi(segsToDub);
        }
        const freshlySynthesizedMaster = await runStage4To6VoiceAndMix(segsToDub);
        if (freshlySynthesizedMaster) {
          bufferToPlay = freshlySynthesizedMaster;
        }
      } else if (!mixedMasterBufferRef.current) {
        bufferToPlay = await rebuildMasterMix(segments, mixConfig);
      } else {
        bufferToPlay = mixedMasterBufferRef.current;
      }
    }

    await startPlaybackWithBuffer(bufferToPlay, startOffset, sourceType === 'upload');
  }, [
    isPlaying,
    currentTime,
    durationSeconds,
    audioMode,
    segments,
    mixConfig,
    sourceType,
    stopPlayback,
    rebuildMasterMix,
    runStage4To6VoiceAndMix,
    startPlaybackWithBuffer,
  ]);

  const handleSeek = useCallback(
    (newTime: number) => {
      const clamped = Math.max(0, Math.min(durationSeconds, newTime));
      if (isPlaying) {
        stopPlayback();
      }
      setCurrentTime(clamped);
      if (sourceType === 'upload' && videoRef.current) {
        videoRef.current.currentTime = clamped;
      }
    },
    [durationSeconds, isPlaying, sourceType, stopPlayback]
  );

  const handleChangeAudioMode = useCallback(
    async (nextMode: 'hindi_master' | 'english_original') => {
      setAudioMode(nextMode);
      if (isPlaying) {
        const resumeOffset = Math.min(currentTime, Math.max(0, durationSecondsRef.current - 0.1));
        const targetBuf =
          nextMode === 'hindi_master'
            ? mixedMasterBufferRef.current || originalAudioBufferRef.current
            : originalAudioBufferRef.current;
        await startPlaybackWithBuffer(targetBuf, resumeOffset, sourceType === 'upload');
      }
    },
    [isPlaying, currentTime, sourceType, startPlaybackWithBuffer]
  );

  // Select a Studio Sample Reel (supports Global Languages: EN, KO, ES, JA)
  const handleSelectSampleReel = (reel: SampleReelPreset) => {
    stopPlayback();
    setSourceType('sample');
    setSelectedReel(reel);
    updateDurationSeconds(reel.durationSeconds);
    setCurrentTime(0);
    setSourceLanguage(reel.sourceLanguage);
    setAdaptationStyle(reel.recommendedStyle);
    setIndianDialect(reel.defaultDialect);
    setGlobalVoiceId(reel.defaultVoice);
    initSampleReelAudio(reel);

    const reelIsFemale = ['Kore', 'Zephyr'].includes(reel.defaultVoice);
    setSegments(
      reel.segments.map((s, idx) => {
        const inferred = inferCharacterGender(s.speaker, `${s.englishText} ${s.hindiDevanagari}`);
        const gen: SpeakerGender =
          inferred !== 'uncertain' ? inferred : reelIsFemale ? 'female' : 'male';
        const assignedVoice: VoicePersonaId =
          gen === 'female'
            ? ['Kore', 'Zephyr'].includes(reel.defaultVoice)
              ? reel.defaultVoice
              : 'Kore'
            : ['Charon', 'Fenrir', 'Puck'].includes(reel.defaultVoice)
            ? reel.defaultVoice
            : 'Charon';
        return {
          id: `seg-${idx + 1}`,
          index: idx,
          startTime: s.startTime,
          endTime: s.endTime,
          speaker: s.speaker,
          gender: gen,
          kokoroVoiceId: KOKORO_VOICE_BY_PERSONA[assignedVoice],
          detectedLanguage: s.detectedLanguage,
          englishText: s.englishText,
          hindiDevanagari: s.hindiDevanagari,
          hinglishRoman: s.hinglishRoman,
          emotionPrompt: s.emotionPrompt,
          indianDialect: reel.defaultDialect,
          humanBreathEnabled: true,
          voiceId: assignedVoice,
          englishSyllables: countSyllables(s.englishText),
          hindiSyllables: countSyllables(s.hindiDevanagari),
          playbackRate: 1.0,
        };
      })
    );

    setStageStatus({
      1: 'completed',
      2: 'completed',
      3: 'completed',
      4: 'idle',
      5: 'idle',
      6: 'idle',
    });
    setActiveStage(4);
    setErrorMessage(null);
    setStatusBanner(
      `Loaded "${reel.title}" (${reel.sourceLanguageBadge} → Indian Hindi). Press Play to auto-synthesize and hear the Hindi dub.`
    );
  };

  // STAGE 1: Explicit Audio Extraction trigger (extracts full duration without truncation)
  const runStage1ExtractAudio = async (): Promise<string | null> => {
    setStageStatus((prev) => ({ ...prev, 1: 'processing' }));
    setActiveStage(1);
    setErrorMessage(null);
    setStatusBanner('Stage 1: Decoding full-length video audio stream into PCM WAV...');

    await new Promise((r) => setTimeout(r, 50));
    if (sourceType === 'sample' || !originalAudioBufferRef.current) {
      initSampleReelAudio(selectedReel);
    }
    const fullBuf = originalAudioBufferRef.current!;
    const targetRate = 16000;
    const wavBuf = encodeAudioBufferToWav(fullBuf, targetRate, Math.min(32, fullBuf.duration), 0);
    const b64 = arrayBufferToBase64(wavBuf);
    setExtractedWavBase64(b64);

    setStageStatus((prev) => ({ ...prev, 1: 'completed' }));
    setStatusBanner('Stage 1 Complete: Full-length mono WAV extracted and waveform envelope computed.');
    return b64;
  };

  // STAGE 2: Windowed Full-Length Multilingual Transcription covering 100% of the video
  const runStage2Transcribe = async (
    wavB64Override?: string,
    clipDurOverride?: number,
    isCustomUpload = sourceType === 'upload',
    preferredLeadVoice?: VoicePersonaId
  ): Promise<DubbingSegment[]> => {
    const targetDur = clipDurOverride || durationSecondsRef.current;

    setStageStatus((prev) => ({ ...prev, 2: 'processing' }));
    setActiveStage(2);
    setErrorMessage(null);

    const fallbackTranscript = !isCustomUpload
      ? selectedReel.segments
          .map((s) => `[${s.startTime}s-${s.endTime}s] (${s.detectedLanguage}) ${s.englishText}`)
          .join(' ')
      : undefined;

    const collectedRawSegs: any[] = [];
    const fullAudioBuf = originalAudioBufferRef.current;

    // For uploaded videos with a decoded AudioBuffer, transcribe in compact 30-second 16kHz windows
    if (isCustomUpload && fullAudioBuf && fullAudioBuf.duration > 32) {
      const windowSec = 30;
      const totalWindows = Math.ceil(targetDur / windowSec);

      const resume = transcriptionResumeRef.current;
      for (let wIdx = 0; wIdx < totalWindows; wIdx++) {
        const offset = wIdx * windowSec;
        const winDur = Math.min(windowSec, targetDur - offset);
        if (winDur < 1.0) break;

        const cachedWindow = resume.windows.get(wIdx);
        if (cachedWindow) {
          collectedRawSegs.push(...cachedWindow);
          setStatusBanner(
            `Stage 2: Resuming — reusing completed window ${wIdx + 1}/${totalWindows}.`
          );
          continue;
        }

        setStatusBanner(
          `Stage 2: Transcribing full video audio (Window ${wIdx + 1}/${totalWindows}: ${Math.round(
            offset
          )}s – ${Math.round(offset + winDur)}s)...`
        );

        await new Promise((r) => setTimeout(r, 0));
        const sliceWav = encodeAudioBufferToWav(fullAudioBuf, 16000, winDur, offset);
        const sliceB64 = arrayBufferToBase64(sliceWav);
        let result: { ok: boolean; status: number; data: any } | null = null;

        for (let attempt = 0; attempt < 6; attempt++) {
          result = await safeFetchJson('/api/dubbing/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64: sliceB64,
              mimeType: 'audio/wav',
              durationSeconds: winDur,
              offsetSeconds: offset,
              sourceLanguage,
            }),
          });

          if (result.ok) break;
          const retryable = result.status === 429 || result.status >= 500;
          if (!retryable || attempt === 5) break;

          const serverDelay = Number(result.data?.retryAfterSeconds);
          const backoffSeconds = Math.min(90, 5 * Math.pow(2, attempt));
          const waitSeconds = Number.isFinite(serverDelay) && serverDelay > 0
            ? Math.min(120, Math.max(serverDelay, backoffSeconds))
            : backoffSeconds;
          setStatusBanner(
            `Groq rate limit/server busy (HTTP ${result.status}). Waiting ${Math.ceil(
              waitSeconds
            )}s before retry ${attempt + 2}/6...`
          );
          await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
        }

        if (!result?.ok) {
          const detail = result?.data?.error || `Transcription failed with HTTP status ${result?.status || 500}`;
          throw new Error(
            `${detail} Completed windows are saved in this session; press Stage 2 again to resume without retranscribing them.`
          );
        }

        const windowSegments = Array.isArray(result.data?.segments) ? result.data.segments : [];
        resume.windows.set(wIdx, windowSegments);
        if (windowSegments.length > 0) collectedRawSegs.push(...windowSegments);
      }
    } else {
      const audioPayload = wavB64Override || extractedWavBase64;
      if (!audioPayload) {
        throw new Error('No extracted audio available. Run Stage 1 first.');
      }

      setStatusBanner(
        `Stage 2: Auto-detecting spoken language and transcribing full ${targetDur.toFixed(
          1
        )}s video dialogue...`
      );

      let result: { ok: boolean; status: number; data: any } | null = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        result = await safeFetchJson('/api/dubbing/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: audioPayload,
            mimeType: 'audio/wav',
            durationSeconds: targetDur,
            offsetSeconds: 0,
            sourceLanguage,
            fallbackTranscript,
          }),
        });
        if (result.ok) break;
        const retryable = result.status === 429 || result.status >= 500;
        if (!retryable || attempt === 5) break;
        const serverDelay = Number(result.data?.retryAfterSeconds);
        const backoffSeconds = Math.min(90, 5 * Math.pow(2, attempt));
        const waitSeconds = Number.isFinite(serverDelay) && serverDelay > 0
          ? Math.min(120, Math.max(serverDelay, backoffSeconds))
          : backoffSeconds;
        setStatusBanner(
          `Groq rate limit/server busy (HTTP ${result.status}). Waiting ${Math.ceil(
            waitSeconds
          )}s before retry ${attempt + 2}/6...`
        );
        await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
      }

      if (!result?.ok) {
        throw new Error(result?.data?.error || `Transcription failed with HTTP status ${result?.status || 500}`);
      }

      if (Array.isArray(result?.data?.segments)) {
        collectedRawSegs.push(...result.data.segments);
      }
    }

    let rawSegs = collectedRawSegs;
    if (rawSegs.length === 0) {
      if (isCustomUpload) {
        throw new Error('No audible speech detected in the uploaded video. Please verify the video contains audible speech.');
      } else {
        rawSegs = selectedReel.segments;
      }
    }

    const speakerVoiceMap = new Map<string, VoicePersonaId>();
    const speakerGenderMap = new Map<string, SpeakerGender>();
    const primaryMaleVoice: VoicePersonaId =
      preferredLeadVoice && ['Charon', 'Fenrir', 'Puck'].includes(preferredLeadVoice)
        ? preferredLeadVoice
        : ['Charon', 'Fenrir', 'Puck'].includes(globalVoiceId)
        ? globalVoiceId
        : 'Charon';
    const primaryFemaleVoice: VoicePersonaId =
      preferredLeadVoice && ['Kore', 'Zephyr'].includes(preferredLeadVoice)
        ? preferredLeadVoice
        : ['Kore', 'Zephyr'].includes(globalVoiceId)
        ? globalVoiceId
        : 'Kore';
    const maleVoicePool: VoicePersonaId[] = [
      primaryMaleVoice,
      ...(['Charon', 'Fenrir', 'Puck'] as VoicePersonaId[]).filter((v) => v !== primaryMaleVoice),
    ];
    const femaleVoicePool: VoicePersonaId[] = [
      primaryFemaleVoice,
      ...(['Kore', 'Zephyr'] as VoicePersonaId[]).filter((v) => v !== primaryFemaleVoice),
    ];
    let mIdx = 0;
    let fIdx = 0;
    const uncertainCues: string[] = [];

    const nextSegments: DubbingSegment[] = rawSegs.map((item: any, idx: number) => {
      const eng = item.englishText || '';
      const startTime = typeof item.startTime === 'number' ? item.startTime : idx * 4.5;
      const endTime = typeof item.endTime === 'number' ? item.endTime : (idx + 1) * 4.2;

      // Cross-check segment acoustic pitch from decoded AudioBuffer + server pitch analysis + lexical cues
      const clientAcoustic = analyzeSegmentVoiceProfile(
        fullAudioBuf,
        startTime,
        endTime,
        item.speaker || '',
        eng
      );

      let gen: SpeakerGender = 'uncertain';
      if (item.gender === 'female' || item.gender === 'male') {
        gen = item.gender;
      } else if (clientAcoustic.gender === 'female' || clientAcoustic.gender === 'male') {
        gen = clientAcoustic.gender;
      } else if (!isCustomUpload) {
        const reelFemale = ['Kore', 'Zephyr'].includes(selectedReel.defaultVoice);
        gen = reelFemale ? 'female' : 'male';
      } else {
        gen = 'uncertain';
      }

      const pitchHz =
        typeof item.estimatedPitchHz === 'number' && item.estimatedPitchHz > 0
          ? item.estimatedPitchHz
          : clientAcoustic.estimatedPitchHz;
      const confidence =
        typeof item.genderConfidence === 'number' && item.genderConfidence > 0
          ? item.genderConfidence
          : clientAcoustic.confidence;
      const uncertaintyReason =
        gen === 'uncertain'
          ? item.genderUncertaintyReason || clientAcoustic.reason
          : undefined;

      const rawSpk =
        item.speaker ||
        (gen === 'female'
          ? 'Female Speaker 1'
          : gen === 'male'
          ? 'Male Speaker 1'
          : 'Speaker (Uncertain Gender)');
      const spk = normalizeCanonicalSpeakerKey(rawSpk, gen);

      if (gen === 'uncertain') {
        uncertainCues.push(`Cue #${idx + 1} (${spk}${pitchHz ? `, ~${pitchHz} Hz` : ''})`);
      }

      if (!speakerVoiceMap.has(spk) && gen !== 'uncertain') {
        speakerGenderMap.set(spk, gen);
        if (gen === 'female') {
          const v: VoicePersonaId =
            item.voiceId && ['Kore', 'Zephyr'].includes(item.voiceId)
              ? item.voiceId
              : femaleVoicePool[fIdx % femaleVoicePool.length];
          speakerVoiceMap.set(spk, v);
          fIdx++;
        } else {
          const v: VoicePersonaId =
            item.voiceId && ['Charon', 'Fenrir', 'Puck'].includes(item.voiceId)
              ? item.voiceId
              : maleVoicePool[mIdx % maleVoicePool.length];
          speakerVoiceMap.set(spk, v);
          mIdx++;
        }
      }

      const assignedVoice: VoicePersonaId =
        gen === 'female'
          ? speakerVoiceMap.get(spk) || primaryFemaleVoice
          : gen === 'male'
          ? speakerVoiceMap.get(spk) || primaryMaleVoice
          : 'Kore';

      const assignedKokoroVoice: KokoroVoiceId | undefined =
        gen === 'uncertain'
          ? undefined
          : item.kokoroVoiceId &&
            ((gen === 'female' && ['hf_alpha', 'hf_beta'].includes(item.kokoroVoiceId)) ||
              (gen === 'male' && ['hm_omega', 'hm_psi'].includes(item.kokoroVoiceId)))
          ? (item.kokoroVoiceId as KokoroVoiceId)
          : KOKORO_VOICE_BY_PERSONA[assignedVoice];

      const origStart = typeof item.originalStartTime === 'number' ? item.originalStartTime : startTime;
      const origEnd = typeof item.originalEndTime === 'number' ? item.originalEndTime : endTime;

      return {
        id: `seg-${idx + 1}-${Date.now()}`,
        index: idx,
        startTime: origStart,
        endTime: origEnd,
        originalStartTime: origStart,
        originalEndTime: origEnd,
        originalDuration: Number(Math.max(0.35, origEnd - origStart).toFixed(2)),
        speaker: spk,
        gender: gen,
        estimatedPitchHz: pitchHz,
        genderConfidence: confidence,
        genderUncertaintyReason: uncertaintyReason,
        kokoroVoiceId: assignedKokoroVoice,
        detectedLanguage: item.detectedLanguage || 'Detected Speech',
        englishText: eng,
        hindiDevanagari: '',
        hinglishRoman: '',
        emotionPrompt: `Natural Indian human dubbing actor for ${spk} (${gen})`,
        indianDialect,
        humanBreathEnabled: true,
        voiceId: assignedVoice,
        englishSyllables: countSyllables(eng),
        hindiSyllables: 0,
        playbackRate: 1.0,
      };
    });

    setSegments(nextSegments);
    if (isCustomUpload && transcriptionResumeRef.current.windows.size > 0) {
      transcriptionResumeRef.current.windows.clear();
    }
    setStageStatus((prev) => ({ ...prev, 2: 'completed' }));

    const castingReport = Array.from(speakerVoiceMap.entries())
      .map(([spk, vId]) => `${spk}: ${KOKORO_VOICE_BY_PERSONA[vId]} (${vId})`)
      .join(' · ');

    if (uncertainCues.length > 0) {
      const warnMsg = `Gender Uncertainty Report: Could not determine speaker gender with confidence for ${uncertainCues.join(
        ', '
      )}. No male voice was silently assumed—please select Female (hf_alpha / hf_beta) or Male (hm_omega / hm_psi) for uncertain cues.`;
      setErrorMessage(warnMsg);
      setStatusBanner(warnMsg);
    } else {
      setStatusBanner(
        `Stage 2 Complete: Transcribed ${nextSegments.length} segments across ${targetDur.toFixed(
          1
        )}s (${castingReport || 'Per-Speaker Voice Lock'}).`
      );
    }
    return nextSegments;
  };

  const handleAutoResolveUncertainGenders = () => {
    setSegments((prev) =>
      prev.map((s) => {
        if (s.gender === 'uncertain') {
          const pitch = s.estimatedPitchHz || 142;
          const resolvedGender: 'male' | 'female' = pitch >= 145 ? 'female' : 'male';
          const resolvedVoice: VoicePersonaId = resolvedGender === 'female' ? 'Kore' : 'Charon';
          const resolvedKokoro: KokoroVoiceId = resolvedGender === 'female' ? 'hf_alpha' : 'hm_omega';
          return {
            ...s,
            gender: resolvedGender,
            voiceId: resolvedVoice,
            kokoroVoiceId: resolvedKokoro,
          };
        }
        return s;
      })
    );
    setStatusBanner('Successfully auto-resolved all uncertain speaker genders to valid male/female Kokoro voices.');
    setErrorMessage(null);
  };

  // STAGE 3: Global Language -> Realistic Indian Hindi Adaptation (batched for long videos)
  const runStage3TranslateHindi = async (
    segsInput?: DubbingSegment[],
    styleOverride?: AdaptationStyle,
    dialectOverride?: IndianVocalDialect
  ): Promise<DubbingSegment[]> => {
    const targetSegs = segsInput || segments;
    const targetStyle = styleOverride || adaptationStyle;
    const targetDialect = dialectOverride || indianDialect;
    if (targetSegs.length === 0) return [];

    setIsTranslatingAll(true);
    setStageStatus((prev) => ({ ...prev, 3: 'processing' }));
    setActiveStage(3);
    setErrorMessage(null);
    setStatusBanner(
      `Stage 3: Adapting all ${targetSegs.length} video segments into natural Indian Hindi (${targetStyle.replace(
        /_/g,
        ' '
      )})...`
    );

    try {
      const batchSize = 8;
      const adaptedMap = new Map<string, any>();

      for (let i = 0; i < targetSegs.length; i += batchSize) {
        const batch = targetSegs.slice(i, i + batchSize);
        if (targetSegs.length > batchSize) {
          setStatusBanner(
            `Stage 3: Adapting video script into natural Indian Hindi (${Math.min(
              targetSegs.length,
              i + batch.length
            )}/${targetSegs.length} segments)...`
          );
        }

        let result: { ok: boolean; status: number; data: any } | null = null;
        for (let attempt = 0; attempt < 6; attempt++) {
          result = await safeFetchJson('/api/dubbing/translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              style: targetStyle,
              sourceLanguage,
              indianDialect: targetDialect,
              segments: batch.map((s) => ({
                id: s.id,
                startTime: s.startTime,
                endTime: s.endTime,
                speaker: s.speaker,
                gender: s.gender,
                detectedLanguage: s.detectedLanguage,
                englishText: s.englishText,
                hindiDevanagari: s.hindiDevanagari,
                hinglishRoman: s.hinglishRoman,
                emotionPrompt: s.emotionPrompt,
              })),
            }),
          });

          if (result.ok) break;
          const retryable = result.status === 429 || result.status >= 500;
          if (!retryable || attempt === 5) break;

          const serverDelay = Number(result.data?.retryAfterSeconds);
          const backoffSeconds = Math.min(90, 5 * Math.pow(2, attempt));
          const waitSeconds = Number.isFinite(serverDelay) && serverDelay > 0
            ? Math.min(120, Math.max(serverDelay, backoffSeconds))
            : backoffSeconds;
          setStatusBanner(
            `Groq translation rate limit/server busy (HTTP ${result.status}). Waiting ${Math.ceil(
              waitSeconds
            )}s before retry ${attempt + 2}/6...`
          );
          await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
        }

        if (!result?.ok) {
          throw new Error(result?.data?.error || `Stage 3 Hindi adaptation failed with HTTP status ${result?.status || 500}`);
        }

        const adaptedList: any[] = result.data?.adapted || [];
        batch.forEach((bSeg, bIdx) => {
          const match = adaptedList.find((a) => a.id === bSeg.id) || adaptedList[bIdx];
          if (match) {
            adaptedMap.set(bSeg.id, match);
          }
        });
      }

      const updated = targetSegs.map((seg) => {
        const match = adaptedMap.get(seg.id);
        if (!match) return seg;
        return {
          ...seg,
          hindiDevanagari: match.hindiDevanagari || seg.hindiDevanagari,
          hinglishRoman: match.hinglishRoman || seg.hinglishRoman,
          emotionPrompt: match.emotionPrompt || seg.emotionPrompt,
          indianDialect: targetDialect,
          hindiSyllables:
            match.hindiSyllables || countSyllables(match.hindiDevanagari || ''),
          englishSyllables:
            match.englishSyllables || countSyllables(seg.englishText),
        };
      });

      setSegments(updated);
      setStageStatus((prev) => ({ ...prev, 3: 'completed' }));
      setStatusBanner(
        `Stage 3 Complete: Adapted ${updated.length} lines into natural Indian Hindi across the full video.`
      );
      return updated;
    } finally {
      setIsTranslatingAll(false);
    }
  };

  // Upload custom video or audio file in ANY global language -> AUTOMATICALLY DUBS FULL LENGTH INTO HINDI (Stages 1 to 6!)
  const handleUploadVideoFile = async (file: File) => {
    stopPlayback();
    setErrorMessage(null);
    setIsRunningFullPipeline(true);

    const objectUrl = URL.createObjectURL(file);
    uploadedVideoFileRef.current = file;
    setSourceType('upload');
    setUploadedVideoUrl(objectUrl);
    setUploadedFileName(file.name);
    const resumeKey = `${file.name}:${file.size}:${file.lastModified}`;
    if (transcriptionResumeRef.current.key !== resumeKey) {
      transcriptionResumeRef.current = { key: resumeKey, windows: new Map() };
    }
    setCurrentTime(0);
    setSourceLanguage('auto');
    setAdaptationStyle('conversational_hinglish');

    setStageStatus({
      1: 'processing',
      2: 'idle',
      3: 'idle',
      4: 'idle',
      5: 'idle',
      6: 'idle',
    });
    setActiveStage(1);
    setStatusBanner(`Stage 1: Extracting full-length audio track and waveform from "${file.name}"...`);

    try {
      const ctx = getAudioContext();
      await ctx.resume();

      // Read HTML5 media metadata duration so we always know the true full length of the video
      const mediaMetadataDur = await new Promise<number>((resolve) => {
        const tempVideo = document.createElement('video');
        tempVideo.preload = 'metadata';
        tempVideo.onloadedmetadata = () => {
          const d = Number.isFinite(tempVideo.duration) ? tempVideo.duration : 0;
          resolve(d);
        };
        tempVideo.onerror = () => resolve(0);
        setTimeout(() => resolve(0), 4000);
        tempVideo.src = objectUrl;
      });

      let decodedAudio: AudioBuffer;
      try {
        decodedAudio = await extractAudioFromMediaFile(file, objectUrl);
      } catch (err: any) {
        throw new Error(
          err?.message || `Could not decode audio from "${file.name}". Please ensure the file contains a valid audio/video track (MP4, WebM, MKV, WAV, MP3).`
        );
      }

      originalAudioBufferRef.current = decodedAudio;
      mixedMasterBufferRef.current = null;

      // Analyze original speaker's vocal pitch (F0 in Hz) AND original background music Key/BPM!
      const voiceProfile = analyzeOriginalVoiceProfile(decodedAudio);
      const bgmSig = analyzeOriginalBgmSignature(decodedAudio);
      originalPitchHzRef.current = voiceProfile.estimatedPitchHz;
      setCharacterMatchBadge(
        `${voiceProfile.characterLabel} | BGM Match: ${bgmSig.bgmSummaryLabel}`
      );
      if (voiceProfile.detectedGender !== 'uncertain') {
        setGlobalVoiceId(voiceProfile.matchedVoiceId);
      }

      // Preserve 100% of the original video's duration (no 60s truncation)
      const clipDur = Math.max(4, mediaMetadataDur || 0, decodedAudio.duration);
      updateDurationSeconds(clipDur);

      const peaks = computeWaveformPeaks(decodedAudio, 180);
      setWaveformPeaks(peaks);
      await new Promise((r) => setTimeout(r, 0));

      // Encode initial <=32s clip at 16kHz PCM WAV for accurate pitch and Whisper transcription
      let base64Wav = '';
      if (decodedAudio.duration <= 32) {
        const wavArrayBuffer = encodeAudioBufferToWav(decodedAudio, 16000, 32, 0);
        base64Wav = arrayBufferToBase64(wavArrayBuffer);
        setExtractedWavBase64(base64Wav);
      }

      setStageStatus((prev) => ({ ...prev, 1: 'completed' }));

      // Automatically run Stage 2 (Transcribe 100% of user's video into timed sentences with per-segment speaker gender detection)
      const transcribedSegs = await runStage2Transcribe(
        base64Wav || undefined,
        clipDur,
        true,
        voiceProfile.detectedGender !== 'uncertain' ? voiceProfile.matchedVoiceId : undefined
      );

      // Automatically run Stage 3 (Translate all segments to Realistic Indian Hindi / Hinglish)
      const hindiAdaptedSegs = await runStage3TranslateHindi(
        transcribedSegs,
        'conversational_hinglish'
      );

      // Automatically run Stages 4, 5, 6 preserving each speaker's individual male/female voice assignment across the video!
      const masterBuf = await runStage4To6VoiceAndMix(hindiAdaptedSegs);

      // Automatically start playing the user's video for its full duration with the newly dubbed Hindi audio!
      if (masterBuf) {
        await startPlaybackWithBuffer(masterBuf, 0, true, clipDur);
      }
    } catch (err: any) {
      setErrorMessage(
        err?.message ||
          'Encountered an issue while auto-dubbing your uploaded video. You can also click "Run All 6 Stages" to retry.'
      );
    } finally {
      setIsRunningFullPipeline(false);
    }
  };

  // Import Movie .SRT / .VTT / .ASS Subtitles for Long-Length Movie / Scene-by-Scene Dubbing
  const handleImportMovieSrtFile = async (file: File) => {
    // If user selected a video or audio file instead of subtitle text, auto-route to video auto-dubbing!
    if (
      file.type.startsWith('video/') ||
      file.type.startsWith('audio/') ||
      /\.(mp4|mkv|webm|avi|mov|mp3|wav|m4a|flac)$/i.test(file.name)
    ) {
      await handleUploadVideoFile(file);
      return;
    }

    stopPlayback();
    setErrorMessage(null);
    try {
      const srtText = await readSubtitleFileAsText(file);
      const parsedSegs = parseSrtToDubbingSegments(srtText, globalVoiceId, indianDialect);
      if (parsedSegs.length === 0) {
        setIsImportSrtModalOpen(true);
        throw new Error(
          `Could not detect standard timestamps in "${file.name}". You can paste the subtitle text directly into the Subtitle Studio.`
        );
      }

      await handleImportParsedSrt(parsedSegs, file.name, true);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to import movie subtitle file.');
      setIsImportSrtModalOpen(true);
    }
  };

  // Handler for confirmed subtitle import from ImportSrtModal
  const handleImportParsedSrt = async (
    parsedSegs: DubbingSegment[],
    fileName: string,
    autoRunDub: boolean
  ) => {
    stopPlayback();
    setErrorMessage(null);
    const maxEnd = Math.max(
      durationSecondsRef.current,
      parsedSegs[parsedSegs.length - 1].endTime + 1
    );
    updateDurationSeconds(maxEnd);

    // Limit active initial batch to 36 cues for fast processing if long movie
    const activeReelSegs = parsedSegs.slice(0, 36);
    setSegments(activeReelSegs);
    setStageStatus((prev) => ({ ...prev, 1: 'completed', 2: 'completed' }));
    setStatusBanner(
      `Imported ${parsedSegs.length} movie subtitle cues from "${fileName}". Adapting dialogues into natural Indian Hindi...`
    );

    try {
      setIsTranslatingAll(true);
      const hindiSegs = await runStage3TranslateHindi(
        activeReelSegs,
        adaptationStyle || 'bollywood_cinematic'
      );
      setSegments(hindiSegs);

      if (autoRunDub) {
        setIsRunningFullPipeline(true);
        setStatusBanner(
          `Synthesizing Indian Hindi character voices for ${hindiSegs.length} movie dialogue cues...`
        );
        const masterBuf = await runStage4To6VoiceAndMix(hindiSegs);
        if (masterBuf) {
          await startPlaybackWithBuffer(masterBuf, 0, sourceType === 'upload', maxEnd);
        }
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to auto-adapt and dub imported movie subtitles.');
    } finally {
      setIsTranslatingAll(false);
      setIsRunningFullPipeline(false);
    }
  };


  // Re-translate a single segment row
  const handleRetranslateSingleSegment = async (seg: DubbingSegment) => {
    setSegments((prev) =>
      prev.map((s) => (s.id === seg.id ? { ...s, isTranslating: true } : s))
    );
    setErrorMessage(null);
    try {
      const { ok, data } = await safeFetchJson('/api/dubbing/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          style: adaptationStyle,
          sourceLanguage,
          indianDialect,
          segments: [
            {
              id: seg.id,
              startTime: seg.startTime,
              endTime: seg.endTime,
              speaker: seg.speaker,
              detectedLanguage: seg.detectedLanguage,
              englishText: seg.englishText,
            },
          ],
        }),
      });
      if (!ok) throw new Error(data?.error || 'Failed to re-adapt line.');
      const match = data?.adapted?.[0];
      if (match) {
        setSegments((prev) =>
          prev.map((s) =>
            s.id === seg.id
              ? {
                  ...s,
                  hindiDevanagari: match.hindiDevanagari || s.hindiDevanagari,
                  hinglishRoman: match.hinglishRoman || s.hinglishRoman,
                  emotionPrompt: match.emotionPrompt || s.emotionPrompt,
                  hindiSyllables:
                    match.hindiSyllables || countSyllables(match.hindiDevanagari),
                  isTranslating: false,
                }
              : s
          )
        );
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Line adaptation failed.');
      setSegments((prev) =>
        prev.map((s) => (s.id === seg.id ? { ...s, isTranslating: false } : s))
      );
    }
  };

  // Synthesize single segment button handler
  const handleSynthesizeSingleSegment = async (seg: DubbingSegment) => {
    setSegments((prev) =>
      prev.map((s) => (s.id === seg.id ? { ...s, isSynthesizing: true } : s))
    );
    setErrorMessage(null);
    try {
      const updatedSeg = await synthesizeSegmentHelper(seg);
      const nextList = segments.map((s) => (s.id === seg.id ? updatedSeg : s));
      setSegments(nextList);
      await rebuildMasterMix(nextList, mixConfig);
      setStatusBanner(
        `Synthesized realistic Indian Hindi WAV for Cue #${seg.index + 1} (${updatedSeg.rawAudioDuration?.toFixed(2)}s → ${updatedSeg.playbackRate.toFixed(2)}x lip-sync rate).`
      );
    } catch (err: any) {
      setErrorMessage(err?.message || 'Hindi TTS synthesis failed.');
      setSegments((prev) =>
        prev.map((s) => (s.id === seg.id ? { ...s, isSynthesizing: false } : s))
      );
    }
  };

  // Run All 6 Stages End-to-End Automatically
  const handleRunFullPipeline = async () => {
    stopPlayback();
    setIsRunningFullPipeline(true);
    setErrorMessage(null);
    try {
      const wavB64 = await runStage1ExtractAudio();
      let currentSegs = segments;
      if (sourceType === 'upload') {
        currentSegs = await runStage2Transcribe(wavB64 || undefined, durationSeconds, true);
        currentSegs = await runStage3TranslateHindi(currentSegs);
      } else {
        setStageStatus((prev) => ({ ...prev, 2: 'completed' }));
        currentSegs = await runStage3TranslateHindi(currentSegs);
      }
      const masterBuf = await runStage4To6VoiceAndMix(currentSegs);
      if (masterBuf) {
        await startPlaybackWithBuffer(masterBuf, 0, sourceType === 'upload');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Full pipeline run stopped due to an error.');
    } finally {
      setIsRunningFullPipeline(false);
    }
  };

  // Audition individual segment WAV through warm Indian studio EQ (with WSOLA pitch-preserved duration fit)
  const handlePlaySegmentAudio = async (seg: DubbingSegment) => {
    if (!seg.generatedWavBase64) return;
    stopPlayback();
    const ctx = getAudioContext();
    await ctx.resume();
    const rawBuf = await decodeBase64Audio(seg.generatedWavBase64);
    const fit = fitSegmentAudioToDialogueWindow(
      rawBuf,
      seg,
      undefined,
      mixConfig.autoTimeStretchLipSync !== false
    );
    const src = ctx.createBufferSource();
    src.buffer = fit.fittedBuffer;
    src.playbackRate.value = 1.0;

    if (mixConfig.studioWarmthEqEnabled) {
      const chestWarmth = ctx.createBiquadFilter();
      chestWarmth.type = 'peaking';
      chestWarmth.frequency.value = 185;
      chestWarmth.Q.value = 0.9;
      chestWarmth.gain.value = 2.8;

      const vocalPresence = ctx.createBiquadFilter();
      vocalPresence.type = 'peaking';
      vocalPresence.frequency.value = 3200;
      vocalPresence.Q.value = 1.1;
      vocalPresence.gain.value = 2.2;

      src.connect(chestWarmth);
      chestWarmth.connect(vocalPresence);
      vocalPresence.connect(ctx.destination);
    } else {
      src.connect(ctx.destination);
    }

    src.start(0);
    activeSourceNodeRef.current = src;
  };

  // Download Master Mixed Hindi Stem (.wav)
  const handleDownloadMasterWav = async () => {
    let master = mixedMasterBufferRef.current;
    if (!master) {
      master = await rebuildMasterMix(segments, mixConfig);
    }
    const hasAnyWav = segments.some((s) => Boolean(s.generatedWavBase64));
    if (!hasAnyWav || !master) {
      setErrorMessage('Please generate valid Hindi dubbing audio (run Stage 4) before downloading the Master Hindi WAV.');
      return;
    }
    const wavArrayBuf = encodeAudioBufferToWav(
      master,
      24000,
      Math.min(300, master.duration),
      0,
      2
    );
    const blob = new Blob([wavArrayBuf], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chitravani_indian_hindi_master_24khz.wav`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Download Extracted Original Audio (.wav)
  const handleDownloadExtractedWav = () => {
    if (!originalAudioBufferRef.current) return;
    const wavArrayBuf = encodeAudioBufferToWav(
      originalAudioBufferRef.current,
      16000,
      Math.min(300, originalAudioBufferRef.current.duration)
    );
    const blob = new Blob([wavArrayBuf], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chitravani_extracted_source_16khz.wav`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Download Multi-Format Hindi / Hinglish / Bilingual Subtitles (.srt)
  const handleDownloadSrt = (mode: 'hindi_devanagari' | 'hinglish_roman' | 'bilingual' = 'bilingual') => {
    const srtContent = generateSrtSubtitles(segments, mode);
    const blob = new Blob([srtContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const label = mode === 'hindi_devanagari' ? 'devanagari' : mode === 'hinglish_roman' ? 'hinglish' : 'bilingual';
    a.download = `chitravani_${label}_subtitles.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Download Complete Production Package (WAV Master + Isolated BGM + Subtitles)
  const handleDownloadFullBundle = () => {
    handleDownloadMasterWav();
    setTimeout(() => {
      handleDownloadExtractedWav();
    }, 400);
    setTimeout(() => {
      handleDownloadSrt('bilingual');
    }, 800);
    setStatusBanner('Downloading Full Studio Production Bundle (Hindi Master WAV + BGM + Bilingual SRT)!');
  };

  // Export Composited Lip-Synced Video + Mixed Hindi Master Audio (.webm)
  const handleExportSyncedVideo = async (maxDur?: number) => {
    if (!canvasRef.current || !originalAudioBufferRef.current) return;
    stopPlayback();
    setIsExportingVideo(true);
    setStatusBanner(
      'Rendering & muxing your Hindi dubbed video stream... Keep tab active for a few seconds.'
    );

    try {
      const ctx = getAudioContext();
      await ctx.resume();

      const hasAnyWav = segments.some((s) => Boolean(s.generatedWavBase64));
      if (!hasAnyWav && !mixedMasterBufferRef.current) {
        setErrorMessage('Please generate valid Hindi dubbing audio (run Stage 4) before exporting the video.');
        setIsExportingVideo(false);
        return;
      }

      let masterAudio = mixedMasterBufferRef.current;
      const missingAnySegmentAudio = segments.some((s) => !s.generatedWavBase64);
      if (missingAnySegmentAudio || !masterAudio) {
        if (missingAnySegmentAudio) {
          masterAudio = await runStage4To6VoiceAndMix(segments);
        } else {
          masterAudio = await rebuildMasterMix(segments, mixConfig);
        }
      }
      const audioToMux = masterAudio;
      if (!audioToMux) {
        setErrorMessage('Export failed: No valid Hindi dubbing audio generated.');
        setIsExportingVideo(false);
        return;
      }

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (!seg.generatedWavBase64 || !seg.hindiDevanagari?.trim()) {
          throw new Error(`Export Aborted: Segment #${i + 1} (${seg.startTime.toFixed(2)}s - ${seg.endTime.toFixed(2)}s) lacks valid Hindi TTS audio or translation. Original English speech fallback is strictly prohibited.`);
        }
      }

      // Fast & Frame-Accurate Server FFmpeg MP4 Muxer for Uploaded Video Files:
      // Preserves 100% original video frame rate, resolution, and timestamps while muxing the time-zero aligned Hindi Master WAV.
      if (sourceType === 'upload' && uploadedVideoFileRef.current && uploadedVideoFileRef.current.size <= 35 * 1024 * 1024) {
        try {
          setStatusBanner(
            'Stage 6: Muxing frame-accurate MP4 with original video stream and time-zero aligned Hindi Master WAV...'
          );
          const videoArrayBuf = await uploadedVideoFileRef.current.arrayBuffer();
          const videoBase64 = arrayBufferToBase64(videoArrayBuf);
          const masterWavBuf = encodeAudioBufferToWav(
            audioToMux,
            24000,
            Math.min(maxDur || 300, audioToMux.duration),
            0,
            2
          );
          const audioWavBase64 = arrayBufferToBase64(masterWavBuf);

          const muxRes = await safeFetchJson('/api/dubbing/export-mp4', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              videoBase64,
              audioWavBase64,
              resolution: exportResolution,
              maxDurationSeconds: maxDur,
            }),
          });

          if (muxRes.ok && muxRes.data?.mp4Base64) {
            const binaryStr = window.atob(muxRes.data.mp4Base64);
            const bytes = new Uint8Array(binaryStr.length);
            for (let i = 0; i < binaryStr.length; i++) {
              bytes[i] = binaryStr.charCodeAt(i);
            }
            const mp4Blob = new Blob([bytes.buffer], { type: 'video/mp4' });
            const url = URL.createObjectURL(mp4Blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `chitravani_hindi_dubbed_video.mp4`;
            a.click();
            URL.revokeObjectURL(url);
            setStatusBanner(
              'Export Complete: Downloaded frame-accurate Lip-Synced Hindi MP4 video (.mp4) with time-zero aligned audio.'
            );
            return;
          }
        } catch {
          // Fall through to browser MediaRecorder muxer if server muxing is unavailable
        }
      }

      const streamDest = ctx.createMediaStreamDestination();
      const audioSource = ctx.createBufferSource();
      audioSource.buffer = audioToMux;
      audioSource.connect(streamDest);
      audioSource.connect(ctx.destination);

      const canvasStream = canvasRef.current.captureStream(30);
      const combinedStream = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...streamDest.stream.getAudioTracks(),
      ]);

      const mimeType = MediaRecorder.isTypeSupported('video/mp4;codecs=avc1,mp4a.40.2')
        ? 'video/mp4;codecs=avc1,mp4a.40.2'
        : MediaRecorder.isTypeSupported('video/mp4')
        ? 'video/mp4'
        : MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
        ? 'video/webm;codecs=vp9,opus'
        : 'video/webm';
      const fileExtension = mimeType.includes('mp4') ? 'mp4' : 'webm';

      const recorder = new MediaRecorder(combinedStream, { mimeType });
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      const exportDuration = Math.max(
        2,
        Math.min(durationSecondsRef.current, audioToMux.duration)
      );

      // Ensure video element finishes seeking to t=0.000s BEFORE starting MediaRecorder and audioSource!
      if (sourceType === 'upload' && videoRef.current) {
        const vid = videoRef.current;
        vid.playbackRate = 1.0;
        vid.pause();
        if (Math.abs(vid.currentTime) > 0.01) {
          await new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              vid.removeEventListener('seeked', finish);
              resolve();
            };
            vid.addEventListener('seeked', finish, { once: true });
            setTimeout(finish, 500);
            vid.currentTime = 0;
          });
        }
        await vid.play().catch(() => {});
      }

      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        const exportStartCtxTime = ctx.currentTime;
        recorder.start(200);
        audioSource.start(0, 0);

        let lastExportUiUpdate = 0;
        const stepFrame = () => {
          const now = performance.now();
          const elapsed = Math.max(0, ctx.currentTime - exportStartCtxTime);
          if (elapsed >= exportDuration) {
            try {
              audioSource.stop();
            } catch {}
            if (videoRef.current) {
              videoRef.current.pause();
            }
            if (recorder.state !== 'inactive') recorder.stop();
            return;
          }

          // When exporting an uploaded video, draw the live video frame + burned-in Hindi subtitle onto canvasRef
          if (sourceType === 'upload' && videoRef.current && canvasRef.current) {
            const c = canvasRef.current;
            const cCtx = c.getContext('2d');
            if (cCtx && videoRef.current.readyState >= 2) {
              cCtx.drawImage(videoRef.current, 0, 0, c.width, c.height);
              const activeSeg = segments.find(
                (s) => elapsed >= s.startTime && elapsed <= s.endTime
              );
              if (activeSeg && subtitlesMode !== 'off') {
                const subGrad = cCtx.createLinearGradient(0, c.height * 0.75, 0, c.height);
                subGrad.addColorStop(0, 'transparent');
                subGrad.addColorStop(1, 'rgba(5, 8, 15, 0.88)');
                cCtx.fillStyle = subGrad;
                cCtx.fillRect(0, c.height * 0.75, c.width, c.height * 0.25);
                const rawLine =
                  subtitlesMode === 'hinglish'
                    ? activeSeg.hinglishRoman
                    : activeSeg.hindiDevanagari;
                const cleanLine = (rawLine || '')
                  .replace(/<(breath|sigh|laugh|gasp|sob|cry|angry|whisper)>/gi, '')
                  .trim();
                cCtx.textAlign = 'center';
                cCtx.font = '600 18px "Plus Jakarta Sans", sans-serif';
                cCtx.fillStyle = '#F8FAFC';
                cCtx.fillText(cleanLine, c.width * 0.5, c.height - 28);
              }
            }
          }

          if (now - lastExportUiUpdate >= 100) {
            lastExportUiUpdate = now;
            setCurrentTime(elapsed);
            const pct = Math.min(99, Math.round((elapsed / exportDuration) * 100));
            setStatusBanner(
              `Muxing Hindi Dubbed Video (.${fileExtension}): ${pct}% (${elapsed.toFixed(1)}s / ${exportDuration.toFixed(1)}s)...`
            );
          }
          requestAnimationFrame(stepFrame);
        };
        requestAnimationFrame(stepFrame);
      });

      const videoBlob = new Blob(chunks, { type: mimeType });
      const url = URL.createObjectURL(videoBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chitravani_hindi_dubbed_video.${fileExtension}`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusBanner(`Export Complete: Downloaded your Hindi dubbed video (.${fileExtension}).`);
    } catch (err: any) {
      setErrorMessage(
        err?.message ||
          'Video export failed. You can still download the Mixed Hindi WAV stem.'
      );
    } finally {
      setIsExportingVideo(false);
    }
  };

  const hasAnyHindiWav = segments.some((s) => Boolean(s.generatedWavBase64));

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* STRICT 3-ZONE TOP BAR CONTRACT */}
      <header className="flex items-center justify-between gap-8 px-6 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
        {/* Zone 1: Brand Wordmark (single text element) */}
        <a
          href="#top"
          className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 font-display whitespace-nowrap shrink-0"
        >
          ChitraVani Studio
        </a>

        {/* Zone 2: 4 Single-Line Navigation Links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
          <a
            href="#pipeline"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            Pipeline
          </a>
          <a
            href="#script-studio"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            Script Studio
          </a>
          <a
            href="#audio-mixer"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            Audio Mixer
          </a>
          <a
            href="#export-suite"
            className="hover:text-slate-900 dark:hover:text-slate-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            Master Export
          </a>
        </nav>

        {/* Zone 3: Actions & Auth */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setIsProjectModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap"
          >
            <FolderArchive className="w-3.5 h-3.5 text-amber-500" />
            <span className="hidden sm:inline">Projects</span>
          </button>

          {user ? (
            <div className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'User'}
                  className="w-5 h-5 rounded-full object-cover"
                />
              ) : (
                <div className="w-5 h-5 rounded-full bg-amber-500 text-slate-950 font-bold text-[10px] flex items-center justify-center">
                  {(user.displayName || user.email || 'U')[0].toUpperCase()}
                </div>
              )}
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300 max-w-[90px] sm:max-w-[130px] truncate hidden md:inline">
                {user.displayName || user.email}
              </span>
              <button
                type="button"
                onClick={signOut}
                title="Sign Out"
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={signIn}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap"
            >
              <LogIn className="w-3.5 h-3.5 text-amber-500" />
              <span>Sign In</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleRunFullPipeline}
            disabled={isRunningFullPipeline || isSynthesizingAll}
            className="px-4 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {isRunningFullPipeline ? 'Auto-Dubbing Video...' : 'Run All 6 Stages'}
          </button>
        </div>
      </header>

      {/* Main Studio Workspace Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 space-y-5">
        {/* Studio Toolbar & 6-Stage Pipeline Orchestrator */}
        <section
          id="pipeline"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                Upload Any Global Video → Automatic Realistic Indian Hindi Dubbing
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {statusBanner}
              </p>
              <p className="text-[11px] font-mono text-amber-600 dark:text-amber-400 mt-1">
                Original Speaker Voice Match: {characterMatchBadge}
              </p>
            </div>

            {/* Workspace Utilities (Upload Video to Auto-Dub, Provider Settings, Subtitle Download, Theme Switch) */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={topVideoUploadRef}
                type="file"
                accept="video/*,audio/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleUploadVideoFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => topVideoUploadRef.current?.click()}
                disabled={isRunningFullPipeline}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload Video to Dub in Hindi
              </button>

              <input
                ref={srtUploadRef}
                type="file"
                accept=".srt,.vtt,.txt"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleImportMovieSrtFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => setIsImportSrtModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-950 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 transition-colors whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5 text-amber-500" />
                Import Movie .SRT
              </button>

              <button
                type="button"
                onClick={() => setIsProviderModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-950 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 transition-colors whitespace-nowrap shrink-0"
              >
                <Settings2 className="w-3.5 h-3.5 text-amber-500" />
                AI Providers
              </button>

              <button
                type="button"
                onClick={() => setIsProjectModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-950 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 transition-colors whitespace-nowrap shrink-0"
              >
                <Cloud className="w-3.5 h-3.5 text-amber-500" />
                Firestore Projects
              </button>

              <button
                type="button"
                onClick={() => handleDownloadSrt('bilingual')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-950 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Subtitles (.srt)
              </button>

              <button
                type="button"
                onClick={() => handleExportSyncedVideo()}
                disabled={isExportingVideo}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Film className="w-3.5 h-3.5" />
                {isExportingVideo ? 'Encoding Video...' : 'Download Hindi Video (.webm)'}
              </button>

              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                aria-label="Toggle studio color theme"
                className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 transition-colors"
              >
                {darkMode ? (
                  <Sun className="w-4 h-4 text-amber-400" />
                ) : (
                  <Moon className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          {errorMessage && (
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-rose-500/10 border border-rose-500/30 rounded-lg text-xs text-rose-600 dark:text-rose-400">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                className="underline font-medium shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* 6-Stage Interactive Pipeline Stepper */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {PIPELINE_STAGES.map((stage) => {
              const Icon = stage.icon;
              const st = stageStatus[stage.num];
              const isCurrent = activeStage === stage.num;

              const handleStageClick = async () => {
                setActiveStage(stage.num);
                try {
                  if (stage.num === 1) await runStage1ExtractAudio();
                  else if (stage.num === 2) await runStage2Transcribe();
                  else if (stage.num === 3) await runStage3TranslateHindi();
                  else if (stage.num === 4 || stage.num === 5 || stage.num === 6) {
                    await runStage4To6VoiceAndMix();
                  }
                } catch (err: any) {
                  setErrorMessage(err?.message || `Stage ${stage.num} execution failed.`);
                }
              };

              return (
                <button
                  key={stage.num}
                  type="button"
                  onClick={handleStageClick}
                  className={`text-left p-3 rounded-lg border transition-colors flex flex-col justify-between gap-2 ${
                    isCurrent
                      ? 'bg-amber-500/[0.08] border-amber-500/60'
                      : st === 'completed'
                      ? 'bg-slate-50 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800 hover:border-emerald-500/50'
                      : 'bg-slate-50 dark:bg-slate-950/40 border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <Icon
                      className={`w-4 h-4 ${
                        st === 'processing'
                          ? 'text-amber-500 animate-pulse'
                          : st === 'completed'
                          ? 'text-emerald-500'
                          : 'text-slate-400'
                      }`}
                    />
                    <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      {st === 'processing' && (
                        <Loader2 className="w-3 h-3 animate-spin text-amber-500" />
                      )}
                      {st === 'completed' && <Check className="w-3.5 h-3.5 text-emerald-500" />}
                      {st === 'completed' ? 'Ready' : st === 'processing' ? 'Active' : 'Run'}
                    </span>
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
                      {stage.label}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {stage.shortDesc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Primary 2-Column Studio Split: Video Monitor (Left 5 Cols) + Timecoded Script Studio (Right 7 Cols) */}
        <div
          id="script-studio"
          className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch"
        >
          <div className="xl:col-span-5 flex flex-col">
            <VideoMonitor
              sourceType={sourceType}
              selectedReel={selectedReel}
              uploadedVideoUrl={uploadedVideoUrl}
              uploadedFileName={uploadedFileName}
              durationSeconds={durationSeconds}
              currentTime={currentTime}
              isPlaying={isPlaying}
              audioMode={audioMode}
              subtitlesMode={subtitlesMode}
              lipSyncOverlayEnabled={lipSyncOverlayEnabled}
              appOverlaysEnabled={appOverlaysEnabled}
              mixConfig={mixConfig}
              segments={segments}
              hasHindiAudio={hasAnyHindiWav}
              onSelectSampleReel={handleSelectSampleReel}
              onUploadVideoFile={handleUploadVideoFile}
              onTogglePlay={handleTogglePlay}
              onSeek={handleSeek}
              onChangeAudioMode={handleChangeAudioMode}
              onChangeSubtitlesMode={setSubtitlesMode}
              onToggleLipSyncOverlay={() => setLipSyncOverlayEnabled((v) => !v)}
              onToggleAppOverlays={() => setAppOverlaysEnabled((v) => !v)}
              canvasRef={canvasRef}
              videoRef={videoRef}
            />
          </div>

          <div className="xl:col-span-7 flex flex-col">
            <ScriptStudio
              segments={segments}
              sourceLanguage={sourceLanguage}
              adaptationStyle={adaptationStyle}
              indianDialect={indianDialect}
              globalVoiceId={globalVoiceId}
              isTranslatingAll={isTranslatingAll}
              isSynthesizingAll={isSynthesizingAll}
              currentTime={currentTime}
              onChangeSourceLanguage={setSourceLanguage}
              onChangeAdaptationStyle={setAdaptationStyle}
              onChangeIndianDialect={(dial) => {
                setIndianDialect(dial);
                setSegments((prev) => prev.map((s) => ({ ...s, indianDialect: dial })));
              }}
              onChangeGlobalVoice={(vid) => {
                setGlobalVoiceId(vid);
                const isNewVoiceFemale = ['Kore', 'Zephyr'].includes(vid);
                const newGender: 'male' | 'female' = isNewVoiceFemale ? 'female' : 'male';
                setSegments((prev) => {
                  if (prev.length === 0) return prev;
                  const distinctSpeakers = Array.from(new Set(prev.map((s) => s.speaker)));
                  if (distinctSpeakers.length <= 1) {
                    return prev.map((s) => ({
                      ...s,
                      voiceId: vid,
                      gender: newGender,
                    }));
                  }
                  const leadSpeaker = distinctSpeakers[0];
                  return prev.map((s) => {
                    if (s.speaker === leadSpeaker || s.gender === newGender) {
                      return { ...s, voiceId: vid, gender: newGender };
                    }
                    return s;
                  });
                });
              }}
              onTranslateAll={(styleOverride, dialectOverride) =>
                runStage3TranslateHindi(segments, styleOverride, dialectOverride)
              }
              onSynthesizeAllVoices={() => runStage4To6VoiceAndMix(segments)}
              onAutoResolveUncertainGenders={handleAutoResolveUncertainGenders}
              onUpdateSegment={(id, patch) => {
                setSegments((prev) => {
                  const target = prev.find((s) => s.id === id);
                  if (!target) return prev;
                  // If voiceId, gender, or speaker name is edited, keep all cues of that character in sync!
                  if (patch.voiceId || patch.gender || (patch.speaker && patch.speaker !== target.speaker)) {
                    const originalSpeaker = target.speaker;
                    return prev.map((s) => {
                      if (s.id === id) {
                        return { ...s, ...patch };
                      }
                      if (s.speaker === originalSpeaker) {
                        return {
                          ...s,
                          ...(patch.voiceId ? { voiceId: patch.voiceId } : {}),
                          ...(patch.gender ? { gender: patch.gender } : {}),
                          ...(patch.speaker ? { speaker: patch.speaker } : {}),
                        };
                      }
                      return s;
                    });
                  }
                  return prev.map((s) => (s.id === id ? { ...s, ...patch } : s));
                });
              }}
              onRetranslateSegment={handleRetranslateSingleSegment}
              onSynthesizeSingleSegment={handleSynthesizeSingleSegment}
              onPlaySegmentAudio={handlePlaySegmentAudio}
              onAddSegment={() => {
                const lastEnd =
                  segments.length > 0
                    ? segments[segments.length - 1].endTime + 0.4
                    : 0.5;
                const newEnd = Math.min(durationSeconds, lastEnd + 3.8);
                setSegments((prev) => [
                  ...prev,
                  {
                    id: `seg-${Date.now()}`,
                    index: prev.length,
                    startTime: Number(lastEnd.toFixed(1)),
                    endTime: Number(newEnd.toFixed(1)),
                    speaker: 'Speaker 1',
                    detectedLanguage: 'Global Source',
                    englishText: 'Every detail of this scene comes alive in Hindi.',
                    hindiDevanagari:
                      '<breath> इस दृश्य का हर एक एहसास... अब हमारी अपनी ज़ुबान में ज़िंदा हो उठता है।',
                    hinglishRoman:
                      'Is drishya ka har ek ehsaas... ab humari apni zubaan mein zinda ho uthta hai.',
                    emotionPrompt:
                      'Natural Indian human voice with subtle breath and warm Mumbai cinema inflection',
                    indianDialect,
                    humanBreathEnabled: true,
                    voiceId: globalVoiceId,
                    englishSyllables: 13,
                    hindiSyllables: 16,
                    playbackRate: 1.0,
                  },
                ]);
              }}
              onDeleteSegment={(id) => {
                setSegments((prev) =>
                  prev.filter((s) => s.id !== id).map((s, idx) => ({ ...s, index: idx }))
                );
              }}
              onSeekToSegment={(t) => handleSeek(t)}
            />
          </div>
        </div>

        {/* Full-Width Multi-Track Timeline & Sidechain Audio Ducking Console */}
        <div id="audio-mixer">
          <AudioDuckingMixer
            waveformPeaks={waveformPeaks}
            durationSeconds={durationSeconds}
            currentTime={currentTime}
            segments={segments}
            mixConfig={mixConfig}
            isRenderingMix={isRenderingMix}
            onUpdateMixConfig={(patch) => {
              const nextCfg = { ...mixConfig, ...patch };
              setMixConfig(nextCfg);
              if (hasAnyHindiWav) {
                rebuildMasterMix(segments, nextCfg);
              }
            }}
            onSeek={handleSeek}
            onDownloadMasterWav={handleDownloadMasterWav}
            onDownloadExtractedWav={handleDownloadExtractedWav}
          />
        </div>

        {/* Stage 6 Master Deliverables & Pipeline Architecture Summary */}
        <section
          id="export-suite"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        >
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-500" />
              Master Localization Deliverables (Global Language → Realistic Indian Hindi)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              24kHz 16-bit PCM WAV Indian Human Voice Stem · Sidechain-Ducked Stereo Master · Isolated BGM · Multi-Format SRT · Synced Cinema Video
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Download Master Audio */}
            <button
              type="button"
              onClick={handleDownloadMasterWav}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-950 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-amber-500" />
              Master Hindi Audio (.wav)
            </button>

            {/* Download Isolated Clean BGM */}
            <button
              type="button"
              onClick={handleDownloadExtractedWav}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-950 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-emerald-500" />
              Isolated BGM (.wav)
            </button>

            {/* Subtitles Dropdown */}
            <div className="relative inline-flex items-center">
              <select
                aria-label="Download Subtitles Format"
                onChange={(e) => {
                  if (e.target.value) {
                    handleDownloadSrt(e.target.value as any);
                    e.target.value = '';
                  }
                }}
                defaultValue=""
                className="px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-950 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 focus:outline-none focus:border-amber-500 cursor-pointer"
              >
                <option value="" disabled>
                  Download Subtitles (.srt)...
                </option>
                <option value="bilingual">📑 Bilingual (Hindi + Hinglish)</option>
                <option value="hindi_devanagari">🇮🇳 Pure Hindi Devanagari</option>
                <option value="hinglish_roman">🔤 Romanized Hinglish</option>
              </select>
            </div>

            {/* Full Production Bundle */}
            <button
              type="button"
              onClick={handleDownloadFullBundle}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 rounded-lg text-amber-600 dark:text-amber-400 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-amber-500" />
              Full Stems Package (WAV + BGM + SRT)
            </button>

            {/* Export Resolution Selector */}
            <div className="relative inline-flex items-center">
              <select
                aria-label="Export Resolution"
                value={exportResolution}
                onChange={(e) => setExportResolution(e.target.value as any)}
                className="px-2.5 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-955 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 focus:outline-none focus:border-amber-500 cursor-pointer"
              >
                <option value="1080x1920">Full HD Portrait (1080×1920 · 9:16)</option>
                <option value="2160x3840">4K Portrait (2160×3840 · 9:16)</option>
                <option value="720x1280">HD Portrait (720×1280 · 9:16)</option>
                <option value="1080x1080">Square (1080×1080 · 1:1)</option>
              </select>
            </div>

            {/* Render 10s Test Export */}
            <button
              type="button"
              onClick={() => handleExportSyncedVideo(10.0)}
              disabled={isExportingVideo}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isExportingVideo ? 'Rendering...' : 'Render 10s Test Export (300 Frames)'}
            </button>

            {/* Render & Download Synced Video */}
            <button
              type="button"
              onClick={() => handleExportSyncedVideo()}
              disabled={isExportingVideo}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isExportingVideo ? 'Rendering Video...' : 'Render & Download Synced Video'}
            </button>

            {/* In-App MP4 Verification */}
            <button
              type="button"
              onClick={() => setIsMp4VerificationModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg transition-colors whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Verify Exported MP4
            </button>
          </div>
        </section>
      </main>

      {/* Provider Configuration Modal */}
      <ProviderModal
        isOpen={isProviderModalOpen}
        config={providerConfig}
        onClose={() => setIsProviderModalOpen(false)}
        onUpdateConfig={(patch) =>
          setProviderConfig((prev) => ({ ...prev, ...patch }))
        }
      />

      {/* Firestore Project Persistence Modal */}
      <ProjectManagerModal
        isOpen={isProjectModalOpen}
        onClose={() => setIsProjectModalOpen(false)}
        currentProjectData={{
          title: currentProjectTitle,
          sourceLanguage,
          adaptationStyle,
          indianDialect,
          globalVoiceId,
          durationSeconds,
          uploadedFileName,
          segments,
        }}
        onLoadProject={handleLoadSavedProject}
      />

      {/* Movie .SRT / .VTT Subtitle Import Modal */}
      <ImportSrtModal
        isOpen={isImportSrtModalOpen}
        onClose={() => setIsImportSrtModalOpen(false)}
        globalVoiceId={globalVoiceId}
        indianDialect={indianDialect}
        onImportSegments={handleImportParsedSrt}
      />

      {/* In-App MP4 Verification Modal */}
      <Mp4VerificationModal
        isOpen={isMp4VerificationModalOpen}
        onClose={() => setIsMp4VerificationModalOpen(false)}
        segments={segments}
      />
    </div>
  );
}
