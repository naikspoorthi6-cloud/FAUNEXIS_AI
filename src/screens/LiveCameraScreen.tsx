import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ObjectDetection } from '@tensorflow-models/coco-ssd';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  ImagePlus,
  Loader2,
  MinusCircle,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Zap,
  ZapOff,
} from 'lucide-react';
import {
  detectAnimalsInVideo,
  getDetectorBackend,
  loadAnimalDetector,
} from '../lib/animalDetector';
import { captureVideoFrame, type PreparedImage } from '../lib/imageUtils';
import { AnimalTracker } from '../lib/tracker';
import type {
  LiveDetectionHint,
  TrackedLiveAnimal,
  UserPreferences,
} from '../types/faunexis';

interface LiveCameraScreenProps {
  preferences: UserPreferences;
  onBack: () => void;
  onGoToUpload: () => void;
  onAnalyzeCapturedFrame: (image: PreparedImage, hints: LiveDetectionHint[]) => void;
}

type LiveStatusState = 'detected' | 'uncertain' | 'none';

const UNCERTAIN_MIN_SCORE = 0.35;
const INFERENCE_INTERVAL_MS = 140;

export const LiveCameraScreen: React.FC<LiveCameraScreenProps> = ({
  preferences,
  onBack,
  onGoToUpload,
  onAnalyzeCapturedFrame,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const modelRef = useRef<ObjectDetection | null>(null);
  const trackerRef = useRef<AnimalTracker>(new AnimalTracker());
  const rafRef = useRef<number | null>(null);
  const lastRunRef = useRef<number>(0);
  const busyRef = useRef<boolean>(false);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [paused, setPaused] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelLoading, setModelLoading] = useState(true);
  const [modelError, setModelError] = useState<string | null>(null);
  const [trackedAnimals, setTrackedAnimals] = useState<TrackedLiveAnimal[]>([]);
  const [uniqueSessionCount, setUniqueSessionCount] = useState(0);
  const [captured, setCaptured] = useState<{
    image: PreparedImage;
    hints: LiveDetectionHint[];
  } | null>(null);

  const prefsRef = useRef(preferences);
  prefsRef.current = preferences;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const capturedRef = useRef(captured);
  capturedRef.current = captured;
  const facingRef = useRef(facingMode);
  facingRef.current = facingMode;

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setCameraReady(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const clearOverlay = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  const drawDetections = useCallback((items: TrackedLiveAnimal[]) => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    const displayW = canvas.clientWidth;
    const displayH = canvas.clientHeight;
    if (!displayW || !displayH) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(displayW * dpr);
    const targetH = Math.round(displayH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, displayW, displayH);

    if (!prefsRef.current.showBoundingBoxes || items.length === 0) return;

    const vw = video.videoWidth || displayW;
    const vh = video.videoHeight || displayH;

    // Match CSS object-cover projection
    const scale = Math.max(displayW / vw, displayH / vh);
    const offsetX = (displayW - vw * scale) / 2;
    const offsetY = (displayH - vh * scale) / 2;
    const isMirrored = facingRef.current === 'user';

    for (const item of items) {
      const [bx, by, bw, bh] = item.bbox;
      let x = bx * scale + offsetX;
      const y = by * scale + offsetY;
      const w = bw * scale;
      const h = bh * scale;
      if (isMirrored) {
        x = displayW - x - w;
      }

      const color = item.status === 'identified' ? '#22C55E' : '#F59E0B';
      const pct = Math.round(item.confidence * 100);
      const idTag = items.length > 1 ? `#${item.trackId} ` : '';
      const name = item.status === 'identified' ? item.label : 'Species Unknown';
      const confTag = prefsRef.current.showConfidence ? ` · ${pct}%` : '';
      const text = `${idTag}${name}${confTag}`;

      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 8);
      ctx.stroke();

      // Corner emphasis
      const corner = Math.min(18, w * 0.25, h * 0.25);
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x, y + corner);
      ctx.lineTo(x, y);
      ctx.lineTo(x + corner, y);
      ctx.moveTo(x + w - corner, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + corner);
      ctx.moveTo(x, y + h - corner);
      ctx.lineTo(x, y + h);
      ctx.lineTo(x + corner, y + h);
      ctx.moveTo(x + w - corner, y + h);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x + w, y + h - corner);
      ctx.stroke();

      ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
      const textW = ctx.measureText(text).width;
      const boxW = textW + 16;
      const boxH = 26;
      const labelX = Math.max(8, Math.min(displayW - boxW - 8, x));
      const labelY = y - boxH - 6 >= 8 ? y - boxH - 6 : y + 6;

      ctx.fillStyle = 'rgba(9, 31, 21, 0.88)';
      ctx.beginPath();
      ctx.roundRect(labelX, labelY, boxW, boxH, 6);
      ctx.fill();

      ctx.fillStyle = color;
      ctx.fillRect(labelX, labelY + 5, 3, boxH - 10);

      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(text, labelX + 10, labelY + 17);
    }
  }, []);

  // Load on-device TensorFlow.js COCO-SSD model
  useEffect(() => {
    let active = true;
    setModelLoading(true);
    setModelError(null);
    loadAnimalDetector(preferences.modelQuality)
      .then((model) => {
        if (!active) return;
        modelRef.current = model;
        setModelLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        console.error('Failed to load on-device model:', err);
        setModelError(
          'Could not load the on-device detection model. Check your internet connection for the initial download, or upload a photograph instead.',
        );
        setModelLoading(false);
      });
    return () => {
      active = false;
    };
  }, [preferences.modelQuality]);

  // Start camera stream
  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraError(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Camera access is not supported in this browser or context. Use Image Recognition to upload a photograph instead.',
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
        // Fallback when requested facingMode is unavailable (e.g. desktop webcam)
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
      }

      const track = stream.getVideoTracks()[0];
      if (track && typeof track.getCapabilities === 'function') {
        const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
        setTorchSupported(Boolean(caps.torch));
      }

      trackerRef.current.reset();
      setUniqueSessionCount(0);
      setTrackedAnimals([]);
      setCameraReady(true);
    } catch (err) {
      const domErr = err as DOMException;
      if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
        setCameraError(
          'Camera permission was denied. Allow camera access in your browser settings and tap Retry, or upload a photograph instead.',
        );
      } else if (domErr?.name === 'NotFoundError' || domErr?.name === 'DevicesNotFoundError') {
        setCameraError(
          'No camera was found on this device. You can still identify animals by uploading a photograph.',
        );
      } else {
        setCameraError(
          'Unable to start the camera. Close other apps using the camera and retry, or upload a photograph.',
        );
      }
    }
  }, [facingMode, stopCamera]);

  useEffect(() => {
    void startCamera();
    return () => {
      stopCamera();
    };
  }, [startCamera, stopCamera]);

  // Continuous on-device inference loop
  useEffect(() => {
    if (!cameraReady) return;
    let cancelled = false;

    const tick = async (timestamp: number) => {
      if (cancelled) return;
      rafRef.current = requestAnimationFrame((t) => void tick(t));

      if (pausedRef.current || capturedRef.current || busyRef.current) return;
      const video = videoRef.current;
      const model = modelRef.current;
      if (!video || !model) return;
      if (timestamp - lastRunRef.current < INFERENCE_INTERVAL_MS) return;

      busyRef.current = true;
      lastRunRef.current = timestamp;
      try {
        const raw = await detectAnimalsInVideo(video, model, UNCERTAIN_MIN_SCORE);
        if (cancelled) return;
        const tracks = trackerRef.current.update(
          raw,
          Date.now(),
          prefsRef.current.confidenceThreshold,
        );
        drawDetections(tracks);
        setTrackedAnimals(tracks);
        setUniqueSessionCount(trackerRef.current.getUniqueSessionCount());
      } catch (err) {
        console.warn('Frame inference skipped:', err);
      } finally {
        busyRef.current = false;
      }
    };

    rafRef.current = requestAnimationFrame((t) => void tick(t));
    return () => {
      cancelled = true;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [cameraReady, drawDetections]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleSwitchCamera = () => {
    setCaptured(null);
    clearOverlay();
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
  };

  const handleTogglePause = () => {
    setPaused((prev) => !prev);
  };

  const handleResetSessionCount = () => {
    trackerRef.current.reset();
    setTrackedAnimals([]);
    setUniqueSessionCount(0);
    clearOverlay();
  };

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || !cameraReady) return;
    try {
      const image = captureVideoFrame(video);
      const vw = video.videoWidth || 1;
      const vh = video.videoHeight || 1;
      const hints: LiveDetectionHint[] = trackedAnimals.map((t) => ({
        label: t.status === 'identified' ? t.label : 'uncertain animal',
        confidence: t.confidence,
        boundingBox: [
          Math.round((t.bbox[1] / vh) * 1000),
          Math.round((t.bbox[0] / vw) * 1000),
          Math.round(((t.bbox[1] + t.bbox[3]) / vh) * 1000),
          Math.round(((t.bbox[0] + t.bbox[2]) / vw) * 1000),
        ],
      }));
      setCaptured({ image, hints });
    } catch (err) {
      console.error('Capture failed:', err);
    }
  };

  const statusState: LiveStatusState = trackedAnimals.some((a) => a.status === 'identified')
    ? 'detected'
    : trackedAnimals.length > 0
      ? 'uncertain'
      : 'none';

  const statusConfig =
    statusState === 'detected'
      ? {
          bg: 'bg-[#14532D]/95 border-[#22C55E]/60 text-white',
          icon: CheckCircle2,
          title: 'Animal Detected',
          detail:
            trackedAnimals.length === 1
              ? `${trackedAnimals[0].label} · ${Math.round(trackedAnimals[0].confidence * 100)}%`
              : `${trackedAnimals.length} animals in frame`,
        }
      : statusState === 'uncertain'
        ? {
            bg: 'bg-[#78350F]/95 border-[#F59E0B]/60 text-white',
            icon: AlertTriangle,
            title: 'Identification Uncertain',
            detail: 'Animal Detected, Species Unknown',
          }
        : {
            bg: 'bg-[#26302B]/90 border-white/15 text-white/95',
            icon: MinusCircle,
            title: 'No Animal Detected',
            detail: modelLoading
              ? 'Loading on-device detector…'
              : `Scanning locally (${getDetectorBackend().toUpperCase()})`,
          };

  const StatusIcon = statusConfig.icon;

  return (
    <div className="relative flex h-dvh w-full flex-col overflow-hidden bg-forest-950 text-white">
      {/* Live Video Preview or Captured Freeze-Frame */}
      <div className="relative flex-1 overflow-hidden bg-forest-950">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`h-full w-full object-cover ${facingMode === 'user' ? '-scale-x-100' : ''} ${
            captured ? 'hidden' : 'block'
          }`}
        />
        <canvas
          ref={canvasRef}
          className={`pointer-events-none absolute inset-0 h-full w-full ${
            captured ? 'hidden' : 'block'
          }`}
        />

        {captured && (
          <img
            src={captured.image.dataUrl}
            alt="Captured camera frame"
            className="h-full w-full object-contain bg-forest-950"
          />
        )}

        {/* Top Controls Overlay */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-3 bg-gradient-to-b from-forest-950/85 via-forest-950/45 to-transparent px-4 pt-safe pb-8 sm:px-6">
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onBack();
            }}
            aria-label="Back to home"
            className="pointer-events-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/20 bg-forest-950/70 text-white backdrop-blur-md hover:bg-forest-900 transition-colors"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>

          {/* Status Indicator (Green / Yellow / Grey + icon + exact label) */}
          {!cameraError && !captured && (
            <div
              role="status"
              aria-live="polite"
              className={`pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-xl border px-3.5 py-2 backdrop-blur-md ${statusConfig.bg}`}
            >
              {modelLoading ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <StatusIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <div className="min-w-0 text-left">
                <p className="text-xs font-semibold leading-tight whitespace-nowrap truncate">
                  {statusConfig.title}
                </p>
                <p className="mt-0.5 text-[11px] leading-tight text-white/80 tabular-nums truncate">
                  {paused ? 'Scanning paused' : statusConfig.detail}
                </p>
              </div>
            </div>
          )}

          {captured && (
            <div className="rounded-xl border border-white/20 bg-forest-950/80 px-4 py-2 text-xs font-semibold text-white backdrop-blur-md">
              Frame captured
            </div>
          )}

          <div className="pointer-events-auto flex items-center gap-2 shrink-0">
            {!captured && (
              <>
                <button
                  type="button"
                  onClick={() => void handleToggleTorch()}
                  disabled={!torchSupported || !cameraReady}
                  aria-label={torchOn ? 'Turn flash off' : 'Turn flash on'}
                  title={torchSupported ? (torchOn ? 'Flash on' : 'Flash off') : 'Flash unsupported'}
                  className={`flex h-11 w-11 items-center justify-center rounded-xl border backdrop-blur-md transition-colors disabled:opacity-40 ${
                    torchOn
                      ? 'border-[#F59E0B] bg-[#F59E0B] text-forest-950'
                      : 'border-white/20 bg-forest-950/70 text-white hover:bg-forest-900'
                  }`}
                >
                  {torchOn ? <Zap className="h-5 w-5" /> : <ZapOff className="h-5 w-5" />}
                </button>
                <button
                  type="button"
                  onClick={handleTogglePause}
                  disabled={!cameraReady || modelLoading}
                  aria-label={paused ? 'Resume scanning' : 'Pause scanning'}
                  className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/20 bg-forest-950/70 text-white backdrop-blur-md hover:bg-forest-900 disabled:opacity-40 transition-colors"
                >
                  {paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Camera Error State */}
        {cameraError && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-forest-950 p-6">
            <div className="w-full max-w-md rounded-2xl border border-white/15 bg-forest-900 p-6 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-white/10 text-white">
                <Camera className="h-6 w-6" aria-hidden="true" />
              </div>
              <h1 className="mt-4 font-display text-2xl font-semibold text-white">
                Camera unavailable
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-white/80">{cameraError}</p>
              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="min-h-[44px] rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-forest-900 hover:bg-forest-100 whitespace-nowrap transition-colors"
                >
                  Retry camera
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    onGoToUpload();
                  }}
                  className="min-h-[44px] rounded-xl border border-white/25 px-5 py-2.5 text-sm font-medium text-white hover:bg-white/10 whitespace-nowrap transition-colors"
                >
                  Upload photograph
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Model Load Error Banner */}
        {modelError && !cameraError && (
          <div className="absolute inset-x-4 top-24 z-20 mx-auto max-w-md rounded-xl border border-[#F59E0B]/50 bg-[#78350F]/95 px-4 py-3 text-xs leading-relaxed text-white">
            {modelError}
          </div>
        )}
      </div>

      {/* Bottom Thumb-Zone Controls */}
      <div className="z-20 border-t border-white/10 bg-forest-950/95 px-4 pt-3 pb-safe backdrop-blur-md">
        {captured ? (
          <div className="mx-auto flex max-w-md flex-col gap-3 pb-2">
            <p className="text-center text-xs text-white/75">
              {captured.hints.length > 0
                ? `Preliminary on-device hint: ${captured.hints
                    .map((h) => `${h.label} (${Math.round(h.confidence * 100)}%)`)
                    .join(', ')}. Run full AI analysis for species, colors, and habitat.`
                : 'No common animal matched the fast on-device model. Run full AI analysis to inspect for any wildlife species.'}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setCaptured(null)}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-white/25 bg-forest-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-forest-800 whitespace-nowrap transition-colors"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Retake
              </button>
              <button
                type="button"
                onClick={() => {
                  const payload = captured;
                  stopCamera();
                  onAnalyzeCapturedFrame(payload.image, payload.hints);
                }}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-forest-900 hover:bg-forest-100 whitespace-nowrap transition-colors"
              >
                Analyze frame
              </button>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex max-w-md flex-col gap-3 pb-2">
            {/* Live frame summary */}
            <div className="flex items-center justify-between gap-2 text-xs text-white/75 tabular-nums">
              <span className="truncate">
                {trackedAnimals.length > 0
                  ? trackedAnimals
                      .map((a) =>
                        a.status === 'identified'
                          ? `${a.label} ${Math.round(a.confidence * 100)}%`
                          : 'Unknown',
                      )
                      .join(' · ')
                  : 'Frames stay on this device until you capture'}
              </span>
              {uniqueSessionCount > 0 && (
                <button
                  type="button"
                  onClick={handleResetSessionCount}
                  className="shrink-0 text-white/90 underline decoration-white/40 underline-offset-2 hover:text-white"
                >
                  {uniqueSessionCount} tracked
                </button>
              )}
            </div>

            {/* Shutter Row */}
            <div className="grid grid-cols-3 items-center">
              <div className="flex justify-start">
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    onGoToUpload();
                  }}
                  aria-label="Upload from gallery"
                  className="flex h-12 w-12 items-center justify-center rounded-xl border border-white/20 bg-forest-900 text-white hover:bg-forest-800 transition-colors"
                >
                  <ImagePlus className="h-5 w-5" />
                </button>
              </div>

              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={handleCapture}
                  disabled={!cameraReady}
                  aria-label="Capture current frame"
                  className="flex h-16 w-16 items-center justify-center rounded-full border-4 border-white p-1 disabled:opacity-40 active:scale-95 transition-transform"
                >
                  <span className="h-full w-full rounded-full bg-white" />
                </button>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleSwitchCamera}
                  disabled={Boolean(cameraError)}
                  aria-label="Switch camera"
                  className="flex h-12 w-12 items-center justify-center rounded-xl border border-white/20 bg-forest-900 text-white hover:bg-forest-800 disabled:opacity-40 transition-colors"
                >
                  <RefreshCw className="h-5 w-5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
