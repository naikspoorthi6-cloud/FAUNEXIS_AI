import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ImageOff, RefreshCw } from 'lucide-react';
import { isSafeImageDisplayUrl } from '../lib/schemaLimits';

interface SightingPhotoProps {
  photoUrl: string | null | undefined;
  localPhotoDataUrl?: string | null;
  alt: string;
  className?: string;
  imgClassName?: string;
  emptyLabel?: string;
  compact?: boolean;
  showRetryOnError?: boolean;
}

function appendRetryParam(url: string, nonce: number): string {
  if (nonce <= 0 || url.startsWith('data:')) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('_r', String(nonce));
    return parsed.toString();
  } catch {
    return url;
  }
}

export const SightingPhoto: React.FC<SightingPhotoProps> = ({
  photoUrl,
  localPhotoDataUrl,
  alt,
  className = '',
  imgClassName = 'h-full w-full object-cover',
  emptyLabel = 'No photo attached',
  compact = false,
  showRetryOnError = false,
}) => {
  const candidates = useMemo(() => {
    const list: string[] = [];
    if (photoUrl && isSafeImageDisplayUrl(photoUrl)) list.push(photoUrl);
    if (
      localPhotoDataUrl &&
      isSafeImageDisplayUrl(localPhotoDataUrl) &&
      localPhotoDataUrl !== photoUrl
    ) {
      list.push(localPhotoDataUrl);
    }
    return list;
  }, [photoUrl, localPhotoDataUrl]);

  const candidatesKey = `${photoUrl ?? ''}|${localPhotoDataUrl ?? ''}`;
  const [prevKey, setPrevKey] = useState(candidatesKey);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  if (prevKey !== candidatesKey) {
    setPrevKey(candidatesKey);
    setCandidateIndex(0);
    setRetryNonce(0);
    setLoaded(false);
    setExhausted(false);
  }

  const rawSrc = candidates[candidateIndex] ?? null;
  const activeSrc = rawSrc ? appendRetryParam(rawSrc, retryNonce) : null;
  const isRemote = Boolean(activeSrc && !activeSrc.startsWith('data:'));

  useEffect(() => {
    if (!activeSrc) return;
    if (activeSrc.startsWith('data:')) {
      setLoaded(true);
      return;
    }
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [activeSrc]);

  const handleError = () => {
    if (candidateIndex + 1 < candidates.length) {
      setCandidateIndex((i) => i + 1);
      setLoaded(false);
      return;
    }
    setLoaded(false);
    setExhausted(true);
  };

  const handleRetry = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setCandidateIndex(0);
    setExhausted(false);
    setLoaded(false);
    setRetryNonce((n) => n + 1);
  };

  if (candidates.length === 0) {
    return (
      <div
        className={`relative flex items-center justify-center overflow-hidden bg-forest-100/70 text-ink-400 ${className}`}
      >
        <div className="flex flex-col items-center justify-center gap-1.5 px-3 text-center">
          <ImageOff className={compact ? 'h-4 w-4' : 'h-5 w-5'} aria-hidden="true" />
          {!compact && <span className="text-[11px] leading-tight">{emptyLabel}</span>}
        </div>
      </div>
    );
  }

  if (exhausted || !activeSrc) {
    return (
      <div
        className={`relative flex items-center justify-center overflow-hidden bg-forest-100/70 text-ink-500 ${className}`}
      >
        <div className="flex flex-col items-center justify-center gap-1.5 px-3 text-center">
          <ImageOff className={compact ? 'h-4 w-4 text-ink-400' : 'h-5 w-5 text-ink-400'} aria-hidden="true" />
          {!compact && (
            <>
              <span className="text-[11px] leading-tight">Could not load photo</span>
              {showRetryOnError && (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="mt-0.5 inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1 text-[11px] font-semibold text-ink-900 hover:bg-forest-50"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Retry
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`relative overflow-hidden bg-forest-100/70 ${className}`}>
      {isRemote && !loaded && (
        <div
          aria-hidden="true"
          className="absolute inset-0 animate-pulse bg-forest-100"
        />
      )}
      <img
        ref={imgRef}
        key={`${candidatesKey}_${candidateIndex}_${retryNonce}`}
        src={activeSrc}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={handleError}
        className={`${imgClassName} ${isRemote && !loaded ? 'opacity-0' : 'opacity-100'} transition-opacity duration-200`}
      />
    </div>
  );
};
