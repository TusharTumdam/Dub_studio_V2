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
  const [exportedFile, setExportedFile] = useState<File | null>(null);
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [verificationResult, setVerificationResult] = useState<any | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  
  const exportedInputRef = useRef<HTMLInputElement | null>(null);
  const originalInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const handleRunVerification = async () => {
    if (!exportedFile) {
      setErrorMessage('Please select an exported MP4 or WebM video file to verify.');
      return;
    }

    setIsVerifying(true);
    setErrorMessage(null);
    setVerificationResult(null);

    try {
      const formData = new FormData();
      formData.append('exportedMp4', exportedFile);
      if (originalFile) {
        formData.append('originalMp4', originalFile);
      }
      formData.append('segments', JSON.stringify(segments.map((s) => ({
        id: s.id,
        speaker: s.speaker,
        originalStartTime: s.startTime,
        originalEndTime: s.endTime,
      }))));

      const response = await fetch('/api/dubbing/verify-exported-mp4', {
        method: 'POST',
        body: formData,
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
    a.download = `chitravani_verification_evidence_report.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadTxt = () => {
    if (!verificationResult) return;
    const r = verificationResult;
    const textLines = [
      '==================================================',
      'CHITRAVANI STUDIO — PRODUCTION VERIFICATION REPORT',
      '==================================================',
      `Verification Timestamp: ${r.verificationTimestamp || new Date().toISOString()}`,
      `Exported Filename: ${r.evidence?.exportedFilename || 'exported.mp4'}`,
      `Exported File Size: ${r.evidence?.exportedFileSize || 0} bytes`,
      `SHA-256 Hash: ${r.evidence?.sha256Hash || 'N/A'}`,
      `Overall Verdict Status: ${r.status || r.finalVerificationStatus}`,
      '',
      '--- ORIGINAL VS EXPORTED COMPARISON ---',
      `Comparison Tested: ${r.originalVsExportComparison?.tested ? 'YES' : 'NO (NOT TESTED)'}`,
      `Comparison Status: ${r.originalVsExportComparison?.status || 'NOT_TESTED'}`,
      `Details: ${r.originalVsExportComparison?.details || 'N/A'}`,
      '',
      '--- CONTAINER METRICS ---',
      `Original Frame Rate: ${r.containerVerification?.originalFrameRate || 'N/A'}`,
      `Exported Frame Rate: ${r.containerVerification?.exportedFrameRate || 'N/A'}`,
      `Original Duration: ${r.containerVerification?.originalDurationSec || 0}s`,
      `Exported Duration: ${r.containerVerification?.exportedDurationSec || 0}s`,
      `Duration Preserved: ${r.containerVerification?.durationPreserved ? 'YES' : 'NO'}`,
      '',
      '--- HINDI AUDIO VERIFICATION (WHISPER) ---',
      `Hindi Devanagari Detected: ${r.hindiDetected ? 'YES' : 'NO'}`,
      `English Dialogue Suspected: ${r.englishLeakageDetected ? 'YES' : 'NO'}`,
      `Mixed Hindi-English: ${r.mixedHindiEnglish ? 'YES' : 'NO'}`,
      `Whisper Model: ${r.independentHindiVerification?.model || 'whisper-large-v3-turbo'}`,
      '',
      '--- COMPLETE WHISPER TRANSCRIPT ---',
      r.independentHindiVerification?.independentHindiTranscript || '(No transcript)',
      '',
      '--- VERDICT REASON ---',
      r.reason || 'N/A',
      '==================================================',
    ];
    const blob = new Blob([textLines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chitravani_verification_evidence_report.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const status = verificationResult?.finalVerificationStatus || verificationResult?.status;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-amber-500" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Production Verification Hardening (Groq Whisper + FFprobe)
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
            Upload your exported ChitraVani MP4 and (optionally) your original source MP4. The system extracts audio from the exact exported MP4, runs Groq Whisper (<span className="font-mono font-medium">whisper-large-v3-turbo</span>) with language <span className="font-mono font-medium">hi</span>, computes SHA-256 integrity hashes, and validates container durations without mock data.
          </p>

          {/* Dual File Upload Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Exported MP4 Upload */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                1. Exported MP4 Video <span className="text-rose-500">*</span>
              </label>
              <input
                ref={exportedInputRef}
                type="file"
                accept="video/mp4,video/webm,.mp4,.webm"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) setExportedFile(file);
                }}
              />
              <div
                onClick={() => exportedInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-amber-500 rounded-xl p-4 text-center cursor-pointer transition-colors bg-slate-50/50 dark:bg-slate-950/50"
              >
                <Upload className="w-6 h-6 mx-auto text-amber-500 mb-1" />
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                  {exportedFile ? exportedFile.name : 'Select Exported MP4'}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {exportedFile ? `${(exportedFile.size / (1024 * 1024)).toFixed(2)} MB` : 'Required for audio & video check'}
                </div>
              </div>
            </div>

            {/* Original MP4 Upload (Optional) */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                2. Original Source MP4 <span className="text-slate-400">(Optional for comparison)</span>
              </label>
              <input
                ref={originalInputRef}
                type="file"
                accept="video/mp4,video/webm,.mp4,.webm"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) setOriginalFile(file);
                }}
              />
              <div
                onClick={() => originalInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-amber-500 rounded-xl p-4 text-center cursor-pointer transition-colors bg-slate-50/50 dark:bg-slate-950/50"
              >
                <Upload className="w-6 h-6 mx-auto text-emerald-500 mb-1" />
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                  {originalFile ? originalFile.name : 'Select Original MP4 (Optional)'}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {originalFile ? `${(originalFile.size / (1024 * 1024)).toFixed(2)} MB` : 'Enables Original vs Export comparison'}
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleRunVerification}
              disabled={isVerifying || !exportedFile}
              className="px-5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl disabled:opacity-50 transition-colors flex items-center gap-2"
            >
              {isVerifying && <Loader2 className="w-4 h-4 animate-spin" />}
              {isVerifying ? 'Verifying Exported MP4...' : 'Run Production Verification'}
            </button>
          </div>

          {/* Error Message */}
          {errorMessage && (
            <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Verification Results */}
          {verificationResult && !isVerifying && (
            <div className="space-y-5 border-t border-slate-200 dark:border-slate-800 pt-5">
              {/* Status Banner */}
              <div
                className={`p-4 rounded-xl border flex items-center justify-between ${
                  status === 'PASS'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                    : status === 'BLOCKED' || status === 'INCONCLUSIVE'
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-400'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400'
                }`}
              >
                <div className="flex items-center gap-3">
                  {status === 'PASS' ? (
                    <CheckCircle2 className="w-6 h-6 text-emerald-500" />
                  ) : status === 'BLOCKED' || status === 'INCONCLUSIVE' ? (
                    <AlertTriangle className="w-6 h-6 text-amber-500" />
                  ) : (
                    <XCircle className="w-6 h-6 text-rose-500" />
                  )}
                  <div>
                    <div className="text-sm font-bold uppercase tracking-wide">
                      Overall Verdict: {status}
                    </div>
                    <div className="text-xs opacity-90 mt-0.5">
                      {verificationResult.reason || 'Verification completed.'}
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

              {/* Evidence & Integrity Metadata Grid */}
              <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2 text-xs font-mono">
                <div className="text-slate-500 font-semibold uppercase tracking-wider text-[11px] mb-1">
                  Evidence & Integrity Metadata
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-700 dark:text-slate-300">
                  <div>Timestamp: <span className="text-slate-900 dark:text-slate-100">{verificationResult.verificationTimestamp}</span></div>
                  <div>Filename: <span className="text-slate-900 dark:text-slate-100">{verificationResult.evidence?.exportedFilename}</span></div>
                  <div>File Size: <span className="text-slate-900 dark:text-slate-100">{verificationResult.evidence?.exportedFileSize} bytes</span></div>
                  <div className="truncate">SHA-256: <span className="text-slate-900 dark:text-slate-100">{verificationResult.evidence?.sha256Hash}</span></div>
                </div>
              </div>

              {/* Verification Breakdown Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Audio Verification</div>
                  <div
                    className={`text-sm font-bold ${
                      verificationResult.hindiDetected && !verificationResult.englishLeakageDetected
                        ? 'text-emerald-500'
                        : verificationResult.mixedHindiEnglish
                        ? 'text-amber-500'
                        : 'text-rose-500'
                    }`}
                  >
                    {verificationResult.hindiDetected
                      ? verificationResult.mixedHindiEnglish
                        ? 'Mixed Hindi-English'
                        : 'Pure Hindi Verified'
                      : 'Audio Unverified'}
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Video Metadata</div>
                  <div
                    className={`text-sm font-bold ${
                      verificationResult.containerVerification?.durationPreserved
                        ? 'text-emerald-500'
                        : 'text-amber-500'
                    }`}
                  >
                    {verificationResult.containerVerification?.durationPreserved
                      ? `${verificationResult.containerVerification.exportedDurationSec}s (Preserved)`
                      : `${verificationResult.containerVerification?.exportedDurationSec || 0}s`}
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Original vs Exported</div>
                  <div
                    className={`text-sm font-bold ${
                      verificationResult.originalVsExportComparison?.status === 'PASS'
                        ? 'text-emerald-500'
                        : verificationResult.originalVsExportComparison?.status === 'NOT_TESTED'
                        ? 'text-slate-400'
                        : 'text-rose-500'
                    }`}
                  >
                    {verificationResult.originalVsExportComparison?.status || 'NOT_TESTED'}
                  </div>
                </div>
              </div>

              {/* Complete Whisper Transcript */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Complete Whisper Transcript ({verificationResult.independentHindiVerification?.model || 'whisper-large-v3-turbo'} · {verificationResult.independentHindiVerification?.language || 'hi'})
                </div>
                <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-4 text-xs font-mono text-slate-800 dark:text-slate-200 max-h-44 overflow-y-auto whitespace-pre-wrap">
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
