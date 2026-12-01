import React from 'react';
import { X, Cpu, CheckCircle2 } from 'lucide-react';
import { ExternalProviderConfig } from '../types/dubbing';

interface ProviderModalProps {
  isOpen: boolean;
  config: ExternalProviderConfig;
  onClose: () => void;
  onUpdateConfig: (patch: Partial<ExternalProviderConfig>) => void;
}

export const ProviderModal: React.FC<ProviderModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-4">
      <div className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-4 h-4 text-amber-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Hindi Dubbing Provider Pipeline
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="p-4 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4" />
              Selected architecture: Groq + Kokoro
            </div>
            <div className="space-y-2 text-xs text-slate-600 dark:text-slate-400">
              <p><strong>Stage 2 — Transcription:</strong> Groq Whisper, whisper-large-v3-turbo.</p>
              <p><strong>Stage 3 — Translation:</strong> Groq chat model from the server-side GROQ_TRANSLATION_MODEL setting.</p>
              <p><strong>Stage 4 — Hindi speech:</strong> Kokoro Hindi Space through the Gradio Queue API.</p>
            </div>
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              Voice: <code className="font-mono">hf_alpha</code> · Language: <code className="font-mono">hi</code> · Speed: <code className="font-mono">1.0</code>
            </div>
            <p className="text-[11px] text-slate-500">
              GROQ_API_KEY and KOKORO_BASE_URL must be configured in server-side Secrets. No Gemini, ElevenLabs, or NVIDIA credentials are used by this pipeline.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end px-5 py-3 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
