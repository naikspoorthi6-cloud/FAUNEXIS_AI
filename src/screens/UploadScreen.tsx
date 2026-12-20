import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  ImagePlus,
  Loader2,
  RefreshCw,
  ScanSearch,
  SwitchCamera,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import {
  captureVideoFrame,
  ensureImageHash,
  prepareImageFile,
  type PreparedImage,
} from '../lib/imageUtils';
import type { AnalysisErrorCategory, AnalysisErrorState } from '../types/faunexis';

interface UploadScreenProps {
  analyzing: boolean;
  analysisStage?: string | null;
  analysisError: AnalysisErrorState | null;
  pendingImage: PreparedImage | null;
  onSelectImage: (image: PreparedImage | null) => void;
  onAnalyze: (image: PreparedImage) => void;
  onRetryAnalyze?: (image: PreparedImage) => void;
  onRunLocalFallback?: (image: PreparedImage) => void;
  onCancelAnalysis: () => void;
  onOpenLiveCamera: () => void;
}

const ERROR_TITLES: Record<AnalysisErrorCategory, string> = {
  quota: 'Cloud vision quota reached',
  rate_limit: 'Temporarily rate-limited',
  throttled: 'Please slow down briefly',
  network: 'Connection unavailable',
  invalid_image: 'Invalid photograph',
  server: 'Analysis service unavailable',
};

const ANALYSIS_STAGES = [
  'Checking photograph quality',
  'Detecting real animals in frame',
  'Identifying species and visible markings',
];

export const UploadScreen: React.FC<UploadScreenProps> = ({
  analyzing,
  analysisStage,
  analysisError,
  pendingImage,
  onSelectImage,
  onAnalyze,
  onRetryAnalyze,
  onRunLocalFallback,
  onCancelAnalysis,
  onOpenLiveCamera,
}) => {
  const isOnline = useOnlineStatus();
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraSessionRef = useRef(0);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [stageIndex, setStageIndex] = useState(0);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraRetryNonce, setCameraRetryNonce] = useState(0);

  const stopCameraStream = useCallback(() => {
    cameraSessionRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
    setCameraStarting(false);
  }, []);

  const closeCamera = useCallback(() => {
    stopCameraStream();
    setCameraError(null);
    setCameraOpen(false);
  }, [stopCameraStream]);

  useEffect(() => {
    if (!cameraOpen) return;
    let active = true;
    const sessionId = ++cameraSessionRef.current;

    const startStream = async () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setCameraReady(false);
      setCameraError(null);
      setCameraStarting(true);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraStarting(false);
        setCameraError(
          'Live camera capture is not supported in this browser. Use the file picker fallback below.',
        );
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facingMode },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          // Fall back when the requested facingMode is unavailable (e.g. desktop webcam)
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        if (!active || sessionId !== cameraSessionRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
        }
        if (!active || sessionId !== cameraSessionRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        setCameraReady(true);
      } catch (err) {
        if (!active || sessionId !== cameraSessionRef.current) return;
        const domErr = err as DOMException;
        if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
          setCameraError(
            'Camera permission was denied. Allow camera access in your browser settings and try again, or use the file picker fallback below.',
          );
        } else if (domErr?.name === 'NotFoundError' || domErr?.name === 'DevicesNotFoundError') {
          setCameraError(
            'No camera was detected on this device. You can upload a photograph from your gallery instead.',
          );
        } else {
          setCameraError(
            'Could not start the camera. Close other apps using it and retry, or use the file picker fallback below.',
          );
        }
      } finally {
        if (active && sessionId === cameraSessionRef.current) {
          setCameraStarting(false);
        }
      }
    };

    void startStream();

    return () => {
      active = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [cameraOpen, facingMode, cameraRetryNonce]);

  useEffect(() => {
    const retryAt = analysisError?.retryAtMs;
    if (!retryAt || retryAt <= Date.now()) {
      setCooldownSec(0);
      return;
    }
    const update = () => {
      const remaining = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      setCooldownSec(remaining);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [analysisError?.retryAtMs]);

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
    closeCamera();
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

  const handleOpenCamera = () => {
    setFileError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      cameraInputRef.current?.click();
      return;
    }
    setCameraError(null);
    setCameraOpen(true);
  };

  const handleCapturePhoto = async () => {
    const video = videoRef.current;
    if (!video || !cameraReady) return;
    setFileError(null);
    setPreparing(true);
    try {
      const captured = captureVideoFrame(video);
      await ensureImageHash(captured);
      closeCamera();
      onSelectImage(captured);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Could not capture a photograph.');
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

  const activeError: AnalysisErrorState | null = fileError
    ? {
        category: 'invalid_image',
        message: fileError,
        retryAfterSec: null,
        retryAtMs: null,
        canRetry: false,
        canUseLocalFallback: false,
      }
    : analysisError;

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

      {/* Upload Dropzone, Camera Capture, or Preview */}
      {!pendingImage && cameraOpen ? (
        <div className="overflow-hidden rounded-3xl border border-line bg-white">
          <div className="relative aspect-[4/3] w-full overflow-hidden bg-forest-950 sm:aspect-[16/10]">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="h-full w-full object-cover"
            />
            {cameraStarting && !cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-forest-950/80 px-6 text-center text-white">
                <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                <p className="text-sm font-medium">Starting camera…</p>
              </div>
            )}
            {cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-forest-950/95 px-6 text-center text-white">
                <AlertCircle className="h-7 w-7 text-[#FDE68A]" aria-hidden="true" />
                <p className="max-w-md text-sm leading-relaxed text-white/90">{cameraError}</p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCameraError(null);
                      setCameraRetryNonce((prev) => prev + 1);
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-semibold text-ink-900 hover:bg-forest-50 transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry camera
                  </button>
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/30 bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors"
                  >
                    <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    Use device picker
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
            <button
              type="button"
              disabled={!cameraReady || preparing}
              onClick={() => void handleCapturePhoto()}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              {preparing ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Camera className="h-4 w-4" aria-hidden="true" />
              )}
              {preparing ? 'Capturing…' : 'Capture photograph'}
            </button>
            <div className="flex gap-2.5">
              <button
                type="button"
                disabled={cameraStarting || preparing}
                onClick={() => setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))}
                className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-line bg-white px-4 py-2.5 text-sm font-medium text-ink-900 hover:bg-forest-50 disabled:opacity-50 whitespace-nowrap transition-colors sm:flex-initial"
              >
                <SwitchCamera className="h-4 w-4" aria-hidden="true" />
                Switch
              </button>
              <button
                type="button"
                onClick={closeCamera}
                className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-line bg-white px-4 py-2.5 text-sm font-medium text-ink-700 hover:bg-forest-50 whitespace-nowrap transition-colors sm:flex-initial"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : !pendingImage ? (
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
              onClick={handleOpenCamera}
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
                    <p className="text-xs text-ink-500">{analysisStage || ANALYSIS_STAGES[stageIndex]}</p>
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
              <div className="mt-5 space-y-2.5">
                <div className="flex flex-col gap-3 sm:flex-row">
                  <button
                    type="button"
                    onClick={() => onAnalyze(pendingImage)}
                    className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-forest-800 px-6 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 whitespace-nowrap transition-colors"
                  >
                    <ScanSearch className="h-4 w-4" aria-hidden="true" />
                    {isOnline ? 'Analyze image' : 'Analyze on device'}
                  </button>
                  <button
                    type="button"
                    onClick={() => galleryInputRef.current?.click()}
                    className="inline-flex min-h-[48px] items-center justify-center rounded-xl border border-line bg-white px-5 py-2.5 text-sm font-medium text-ink-900 hover:bg-forest-50 whitespace-nowrap transition-colors"
                  >
                    Choose another
                  </button>
                </div>
                {!isOnline && (
                  <p className="text-xs text-ink-500">
                    Offline mode: previously analyzed images load from cache; new photos use on-device detection when available.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Categorized Error Message with Retry */}
      {activeError && (
        <div
          role="alert"
          className={`flex items-start gap-3 rounded-2xl border px-4 py-3.5 text-sm ${
            activeError.category === 'quota' ||
            activeError.category === 'rate_limit' ||
            activeError.category === 'throttled'
              ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#78350F]'
              : 'border-[#FECACA] bg-[#FEF2F2] text-[#7F1D1D]'
          }`}
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-2.5">
            <div>
              <p className="font-semibold">{ERROR_TITLES[activeError.category]}</p>
              <p className="mt-0.5 leading-relaxed opacity-95">{activeError.message}</p>
            </div>
            {pendingImage && !analyzing && (activeError.canRetry || activeError.canUseLocalFallback) && (
              <div className="flex flex-wrap items-center gap-2">
                {activeError.canRetry && (
                  <button
                    type="button"
                    disabled={cooldownSec > 0}
                    onClick={() => (onRetryAnalyze ? onRetryAnalyze(pendingImage) : onAnalyze(pendingImage))}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-current/20 bg-white px-3 py-1.5 text-xs font-semibold text-ink-900 hover:bg-forest-50 disabled:opacity-55 tabular-nums transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    {cooldownSec > 0 ? `Retry in ${cooldownSec}s` : 'Try again'}
                  </button>
                )}
                {activeError.canUseLocalFallback && onRunLocalFallback && (
                  <button
                    type="button"
                    onClick={() => onRunLocalFallback(pendingImage)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-current/20 bg-white/80 px-3 py-1.5 text-xs font-semibold text-ink-900 hover:bg-white transition-colors"
                  >
                    <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
                    Use on-device detection
                  </button>
                )}
              </div>
            )}
          </div>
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
