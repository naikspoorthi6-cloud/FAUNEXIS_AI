import React, { useEffect, useState } from 'react';
import { ImageOff, RefreshCw } from 'lucide-react';
import type { IdentifiedAnimal } from '../types/faunexis';

interface AnnotatedPhotoProps {
  src?: string | null;
  photoUrl?: string | null;
  localPhotoDataUrl?: string | null;
  alt: string;
  animals: IdentifiedAnimal[];
  selectedIndex: number;
  onSelectAnimal?: (index: number) => void;
  showBoxes?: boolean;
  showConfidence?: boolean;
  fallbackTitle?: string;
  fallbackCaption?: string;
}

const BOX_COLORS = [
  '#22C55E', // green
  '#F59E0B', // amber
  '#38BDF8', // sky
  '#FB7185', // rose
  '#A78BFA', // violet
  '#2DD4BF', // teal
];

export const AnnotatedPhoto: React.FC<AnnotatedPhotoProps> = ({
  src,
  photoUrl,
  localPhotoDataUrl,
  alt,
  animals,
  selectedIndex,
  onSelectAnimal,
  showBoxes = true,
  showConfidence = true,
  fallbackTitle,
  fallbackCaption,
}) => {
  const [imgError, setImgError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [dimensions, setDimensions] = useState<{ w: number; h: number }>({ w: 1000, h: 750 });

  // Prefer permanent cloud photoUrl exclusively — never mask a broken cloud URL behind a local copy.
  const hasCloudUrl = Boolean(photoUrl && photoUrl.trim().length > 0);
  const displaySrc = hasCloudUrl ? photoUrl! : localPhotoDataUrl || src || null;

  useEffect(() => {
    setImgError(false);
    setRetryCount(0);
  }, [displaySrc]);

  if (!displaySrc || imgError) {
    const title =
      fallbackTitle ??
      (hasCloudUrl && imgError
        ? 'Could not load cloud photo'
        : 'Photo not available on this device');
    const caption =
      fallbackCaption ??
      (hasCloudUrl && imgError
        ? 'Check your internet connection and retry loading the photo from cloud storage.'
        : 'This identification does not have a cloud photo uploaded yet.');
    return (
      <div className="flex aspect-4/3 w-full flex-col items-center justify-center rounded-2xl border border-line bg-forest-100/70 px-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white text-forest-800 border border-line">
          <ImageOff className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="mt-3 text-sm font-medium text-ink-900">{title}</p>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-ink-500">{caption}</p>
        {hasCloudUrl && imgError && (
          <button
            type="button"
            onClick={() => {
              setImgError(false);
              setRetryCount((c) => c + 1);
            }}
            className="mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-forest-800 hover:bg-forest-50 transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry loading
          </button>
        )}
      </div>
    );
  }

  const { w, h } = dimensions;
  const unit = Math.max(w, h) / 1000;
  const fontSize = Math.max(12, Math.round(24 * unit));
  const labelHeight = Math.round(fontSize * 1.65);
  const padX = Math.round(fontSize * 0.55);

  return (
    <div className="relative overflow-hidden rounded-2xl border border-line bg-forest-950">
      <img
        key={`${displaySrc}_${retryCount}`}
        src={displaySrc}
        alt={alt}
        loading="eager"
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        onLoad={(e) => {
          const img = e.currentTarget;
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            setDimensions({ w: img.naturalWidth, h: img.naturalHeight });
          }
        }}
        className="block max-h-[520px] w-full object-contain"
      />

      {showBoxes && animals.length > 0 && (
        <svg
          viewBox={`0 0 ${w} ${h}`}
          preserveAspectRatio="xMidYMid meet"
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-label="Detected animal bounding boxes"
        >
          {animals.map((animal, idx) => {
            const [ymin, xmin, ymax, xmax] = animal.boundingBox;
            const x = (xmin / 1000) * w;
            const y = (ymin / 1000) * h;
            const bw = Math.max(12 * unit, ((xmax - xmin) / 1000) * w);
            const bh = Math.max(12 * unit, ((ymax - ymin) / 1000) * h);
            const isSelected = idx === selectedIndex;
            const strokeColor =
              animal.identificationStatus === 'uncertain'
                ? '#F59E0B'
                : BOX_COLORS[idx % BOX_COLORS.length];
            const strokeWidth = Math.max(2, (isSelected ? 6 : 3.5) * unit);

            const prefix = animals.length > 1 ? `${idx + 1}. ` : '';
            const suffix = showConfidence ? ` ${animal.confidence}%` : '';
            const labelText = `${prefix}${animal.commonName}${suffix}`;
            const approxTextWidth = labelText.length * fontSize * 0.56 + padX * 2;
            const labelW = Math.min(w - x, Math.max(approxTextWidth, 72 * unit));
            const labelY = y - labelHeight - 2 * unit >= 0 ? y - labelHeight : y;

            return (
              <g
                key={animal.id}
                onClick={onSelectAnimal ? () => onSelectAnimal(idx) : undefined}
                className={onSelectAnimal ? 'pointer-events-auto cursor-pointer' : undefined}
              >
                <rect
                  x={x}
                  y={y}
                  width={bw}
                  height={bh}
                  rx={6 * unit}
                  fill={isSelected ? strokeColor : 'transparent'}
                  fillOpacity={isSelected ? 0.1 : 0}
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                />
                <rect
                  x={x}
                  y={labelY}
                  width={labelW}
                  height={labelHeight}
                  rx={4 * unit}
                  fill={isSelected ? '#091F15' : '#091F15'}
                  fillOpacity={isSelected ? 0.92 : 0.78}
                  stroke={strokeColor}
                  strokeWidth={Math.max(1, 1.5 * unit)}
                />
                <text
                  x={x + padX}
                  y={labelY + labelHeight * 0.68}
                  fill="#FFFFFF"
                  fontSize={fontSize}
                  fontWeight="600"
                  fontFamily="Plus Jakarta Sans, sans-serif"
                >
                  {labelText.length > 30 ? `${labelText.slice(0, 29)}…` : labelText}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
};
