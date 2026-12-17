import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  ImagePlus,
  Loader2,
  ScanSearch,
  Trash2,
  Upload,
} from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { prepareImageFile, type PreparedImage } from '../lib/imageUtils';

interface UploadScreenProps {
  analyzing: boolean;
  analysisError: string | null;
  pendingImage: PreparedImage | null;
  onSelectImage: (image: PreparedImage | null) => void;
  onAnalyze: (image: PreparedImage) => void;
  onCancelAnalysis: () => void;
  onOpenLiveCamera: () => void;
}

const ANALYSIS_STAGES = [
  'Validating photograph quality',
  'Verifying whether a real animal is present',
  'Identifying species, markings, and classification',
];

export const UploadScreen: React.FC<UploadScreenProps> = ({
  analyzing,
  analysisError,
  pendingImage,
  onSelectImage,
  onAnalyze,
  onCancelAnalysis,
  onOpenLiveCamera,
}) => {
  const isOnline = useOnlineStatus();
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [stageIndex, setStageIndex] = useState(0);

  useEffect(() => {
    if (!analyzing) {
      setStageIndex(0);
      return;
    }
    const timer = window.setInterval(() => {
      setStageIndex((prev) => (prev + 1 < ANALYSIS_STAGES.length ? prev + 1 : prev));
    }, 1800);
    return () => window.clearInterval(timer);
  }, [analyzing]);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setFileError(null);
    setPreparing(true);
    try {
      const prepared = await prepareImageFile(file);
      onSelectImage(prepared);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Could not read that image.');
    } finally {
      setPreparing(false);
    }
  };

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void handleFile(file);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (analyzing) return;
    const file = event.dataTransfer.files?.[0];
    void handleFile(file);
  };

  const errorMessage = fileError || analysisError;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-ink-900 sm:text-4xl">
          Image recognition
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-700 sm:text-base">
          Choose a photograph from your gallery or take a new picture. FAUNEXIS AI checks for real animals first, rejects non-animal scenes, and identifies multiple animals separately.
        </p>
      </header>

      {/* Hidden File Inputs */}
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/*"
        onChange={handleInputChange}
        className="hidden"
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleInputChange}
        className="hidden"
      />

      {/* Upload Dropzone or Preview */}
      {!pendingImage ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center rounded-3xl border-2 border-dashed bg-white px-6 py-12 text-center transition-colors sm:py-16 ${
            isDragging ? 'border-forest-700 bg-forest-100/50' : 'border-line'
          }`}
        >
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-forest-100 text-forest-800">
            {preparing ? (
              <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="h-6 w-6" aria-hidden="true" />
            )}
          </div>
          <h2 className="mt-5 font-display text-xl font-semibold text-ink-900">
            {preparing ? 'Preparing photograph…' : 'Select or drop a photograph'}
          </h2>
          <p className="mt-1.5 max-w-sm text-sm text-ink-500">
            Supports JPEG, PNG, and WebP up to 20 MB. Large images are automatically resized before upload.
          </p>

          <div className="mt-7 flex w-full max-w-md flex-col gap-3 sm:flex-row">
            <button
              type="button"
              disabled={preparing}
              onClick={() => galleryInputRef.current?.click()}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              <ImagePlus className="h-4 w-4" aria-hidden="true" />
              Upload from gallery
            </button>
            <button
              type="button"
              disabled={preparing}
              onClick={() => cameraInputRef.current?.click()}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl border border-line bg-white px-5 py-2.5 text-sm font-semibold text-ink-900 hover:bg-forest-50 disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              Take photograph
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-3xl border border-line bg-white">
          <div className="relative overflow-hidden bg-forest-950">
            <img
              src={pendingImage.dataUrl}
              alt="Selected photograph ready for analysis"
              className="block max-h-[460px] w-full object-contain"
            />
            {analyzing && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 overflow-hidden bg-forest-950/35"
              >
                <div className="animate-scan-sweep h-1/2 w-full bg-gradient-to-b from-transparent via-[#22C55E]/35 to-[#22C55E]/60 border-b border-[#22C55E]" />
              </div>
            )}
          </div>

          <div className="p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500 tabular-nums">
              <span>
                Ready for analysis · {pendingImage.width} × {pendingImage.height} px
              </span>
              {!analyzing && (
                <button
                  type="button"
                  onClick={() => {
                    setFileError(null);
                    onSelectImage(null);
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 font-medium text-ink-700 hover:text-[#991B1B] transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Remove
                </button>
              )}
            </div>

            {analyzing ? (
              <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <Loader2 className="h-5 w-5 shrink-0 animate-spin text-forest-800" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-semibold text-ink-900">Analyzing photograph…</p>
                    <p className="text-xs text-ink-500">{ANALYSIS_STAGES[stageIndex]}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onCancelAnalysis}
                  className="min-h-[44px] rounded-xl border border-line bg-white px-4 py-2 text-sm font-medium text-ink-700 hover:bg-forest-50 whitespace-nowrap transition-colors"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="mt-5 flex flex-col gap-3 sm:flex-row">
                <button
                  type="button"
                  disabled={!isOnline}
                  onClick={() => onAnalyze(pendingImage)}
                  className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-forest-800 px-6 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 whitespace-nowrap transition-colors"
                >
                  <ScanSearch className="h-4 w-4" aria-hidden="true" />
                  Analyze image
                </button>
                <button
                  type="button"
                  onClick={() => galleryInputRef.current?.click()}
                  className="inline-flex min-h-[48px] items-center justify-center rounded-xl border border-line bg-white px-5 py-2.5 text-sm font-medium text-ink-900 hover:bg-forest-50 whitespace-nowrap transition-colors"
                >
                  Choose another
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Error Message */}
      {errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3.5 text-sm text-[#7F1D1D]"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <p className="leading-relaxed">{errorMessage}</p>
        </div>
      )}

      {/* Privacy & Accuracy Guidance */}
      <div className="grid grid-cols-1 gap-4 border-t border-line pt-6 text-xs leading-relaxed text-ink-500 sm:grid-cols-2">
        <p>
          <strong className="font-semibold text-ink-700">Privacy:</strong> Only the photograph you explicitly submit is transmitted for analysis and is not retained by the vision service. Saved photos remain stored locally on your device.
        </p>
        <p>
          <strong className="font-semibold text-ink-700">Prefer live scanning?</strong>{' '}
          <button
            type="button"
            onClick={onOpenLiveCamera}
            className="font-semibold text-forest-800 underline decoration-forest-800/40 underline-offset-2 hover:text-forest-900"
          >
            Open live detection
          </button>{' '}
          to scan continuously on-device without uploading frames.
        </p>
      </div>
    </div>
  );
};
