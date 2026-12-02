import React, { useState, useRef } from 'react';
import { ShieldCheck, Upload, Loader2, CheckCircle2, XCircle, AlertTriangle, Download, FileText, X } from 'lucide-react';
import { DubbingSegment } from '../types/dubbing';

interface Mp4VerificationModalProps {
  isOpen: boolean;
  onClose: () => void;
  segments: DubbingSegment[];
}

export const Mp4VerificationModal: React.FC<Mp4VerificationModalProps> = ({
  isOpen,
  onClose,
  segments,
}) => {
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [verificationResult, setVerificationResult] = useState<any | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const handleFileSelected = async (file: File) => {
    setSelectedFile(file);
    setIsVerifying(true);
    setErrorMessage(null);
    setVerificationResult(null);

    try {
      const arrayBuffer = await file.arrayBuffer();
      const base64 = btoa(
        new Uint8Array(arrayBuffer).reduce(
          (data, byte) => data + String.fromCharCode(byte),
          ''
        )
      );

      const response = await fetch('/api/dubbing/verify-exported-mp4', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exportedMp4Base64: base64,
          segments: segments.map((s) => ({
            id: s.id,
            speaker: s.speaker,
            originalStartTime: s.startTime,
            originalEndTime: s.endTime,
          })),
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || `Verification failed with HTTP ${response.status}`);
      }
      setVerificationResult(data);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to verify exported MP4 file.');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleDownloadJson = () => {
    if (!verificationResult) return;
    const blob = new Blob([JSON.stringify(verificationResult, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chitravani_mp4_verification_report.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadTxt = () => {
    if (!verificationResult) return;
    const r = verificationResult;
    const textLines = [
      '========================================',
      'CHITRAVANI STUDIO — MP4 VERIFICATION REPORT',
      '========================================',
      `Verification Status: ${r.status || r.finalVerificationStatus}`,
      `Hindi Devanagari Detected: ${r.hindiDetected ? 'YES' : 'NO'}`,
      `English Leakage Detected: ${r.englishLeakageDetected ? 'YES' : 'NO'}`,
      '',
      '--- CONTAINER METRICS ---',
      `Original Frame Rate: ${r.containerVerification?.originalFrameRate || 'N/A'}`,
      `Exported Frame Rate: ${r.containerVerification?.exportedFrameRate || 'N/A'}`,
      `Original Duration: ${r.containerVerification?.originalDurationSec || 0}s`,
      `Exported Duration: ${r.containerVerification?.exportedDurationSec || 0}s`,
      `Duration Preserved: ${r.containerVerification?.durationPreserved ? 'YES' : 'NO'}`,
      `Exported Byte Size: ${r.containerVerification?.exportedByteSize || 0} bytes`,
      '',
      '--- WHISPER TRANSCRIPTION (hi) ---',
      r.independentHindiVerification?.independentHindiTranscript || '(No transcript)',
      '',
      '--- SEGMENT MEASUREMENTS ---',
      JSON.stringify(r.segmentMeasurements || [], null, 2),
      '========================================',
    ];
    const blob = new Blob([textLines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chitravani_mp4_verification_report.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const status = verificationResult?.finalVerificationStatus || verificationResult?.status;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-amber-500" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              In-App Real MP4 Verification (Groq Whisper)
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Upload your final exported ChitraVani MP4 file. The studio will automatically extract its audio via server-side FFmpeg, transcribe it with Groq Whisper (whisper-large-v3-turbo), and verify Hindi Devanagari coverage, duration, and English dialogue leakage without relying on mock data.
          </p>

          {/* File Upload Box */}
          <div className="space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/webm,.mp4,.webm"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFileSelected(file);
                e.target.value = '';
              }}
            />
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-amber-500 dark:hover:border-amber-500 rounded-xl p-6 text-center cursor-pointer transition-colors bg-slate-50/50 dark:bg-slate-950/50"
            >
              <Upload className="w-8 h-8 mx-auto text-amber-500 mb-2" />
              <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                {selectedFile ? selectedFile.name : 'Click to upload exported MP4 video'}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Supports final rendered .mp4 or .webm files
              </div>
            </div>
          </div>

          {/* Loading State */}
          {isVerifying && (
            <div className="flex flex-col items-center justify-center py-10 space-y-3">
              <Loader2 className="w-8 h-8 text-amber-500 animate-spin" />
              <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                Extracting audio & verifying with Groq Whisper...
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Running ffprobe container check, ffmpeg mono WAV extraction, and Whisper transcription.
              </div>
            </div>
          )}

          {/* Error Message */}
          {errorMessage && (
            <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Verification Results */}
          {verificationResult && !isVerifying && (
            <div className="space-y-5">
              {/* Status Banner */}
              <div
                className={`p-4 rounded-xl border flex items-center justify-between ${
                  status === 'PASS'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                    : status === 'BLOCKED'
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-400'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400'
                }`}
              >
                <div className="flex items-center gap-3">
                  {status === 'PASS' ? (
                    <CheckCircle2 className="w-6 h-6 text-emerald-500" />
                  ) : status === 'BLOCKED' ? (
                    <AlertTriangle className="w-6 h-6 text-amber-500" />
                  ) : (
                    <XCircle className="w-6 h-6 text-rose-500" />
                  )}
                  <div>
                    <div className="text-sm font-bold uppercase tracking-wide">
                      Verification Status: {status}
                    </div>
                    <div className="text-xs opacity-90 mt-0.5">
                      {verificationResult.reason ||
                        (status === 'PASS'
                          ? 'Export verified successfully with Hindi speech and zero English dialogue leakage.'
                          : 'Export verification detected issues or leakage.')}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg shadow-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5 text-amber-500" />
                    JSON
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadTxt}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg shadow-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5 text-emerald-500" />
                    TXT
                  </button>
                </div>
              </div>

              {/* Metrics Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Hindi Devanagari</div>
                  <div
                    className={`text-sm font-bold ${
                      verificationResult.hindiDetected ? 'text-emerald-500' : 'text-rose-500'
                    }`}
                  >
                    {verificationResult.hindiDetected ? 'Detected (PASS)' : 'Not Detected (FAIL)'}
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">English Dialogue Leakage</div>
                  <div
                    className={`text-sm font-bold ${
                      verificationResult.englishLeakageDetected
                        ? 'text-rose-500'
                        : 'text-emerald-500'
                    }`}
                  >
                    {verificationResult.englishLeakageDetected ? 'Leakage Detected' : 'Clean (No Leakage)'}
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Duration Preservation</div>
                  <div
                    className={`text-sm font-bold ${
                      verificationResult.containerVerification?.durationPreserved
                        ? 'text-emerald-500'
                        : 'text-amber-500'
                    }`}
                  >
                    {verificationResult.containerVerification?.durationPreserved
                      ? `${verificationResult.containerVerification.exportedDurationSec}s (Matched)`
                      : `${verificationResult.containerVerification?.exportedDurationSec || 0}s`}
                  </div>
                </div>
              </div>

              {/* Whisper Transcript */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Actual Whisper Transcript ({verificationResult.independentHindiVerification?.model || 'whisper-large-v3-turbo'})
                </div>
                <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-4 text-xs font-mono text-slate-800 dark:text-slate-200 max-h-40 overflow-y-auto whitespace-pre-wrap">
                  {verificationResult.independentHindiVerification?.independentHindiTranscript ||
                    '(No transcript returned)'}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-lg transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
