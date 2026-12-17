import type { TrackedLiveAnimal } from '../types/faunexis';
import type { RawAnimalDetection } from './animalDetector';

function computeIoU(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number {
  const [ax, ay, aw, ah] = a;
  const [bx, by, bw, bh] = b;
  const x1 = Math.max(ax, bx);
  const y1 = Math.max(ay, by);
  const x2 = Math.min(ax + aw, bx + bw);
  const y2 = Math.min(ay + ah, by + bh);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const unionArea = aw * ah + bw * bh - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

/**
 * Lightweight IoU tracker with EMA bounding-box smoothing and short persistence TTL.
 * Prevents counting the same animal multiple times across consecutive video frames.
 */
export class AnimalTracker {
  private tracks: TrackedLiveAnimal[] = [];
  private nextId = 1;
  private uniqueIdsSeen = new Set<number>();
  private readonly iouThreshold = 0.28;
  private readonly maxAgeMs = 450;
  private readonly smoothAlpha = 0.45;

  reset(): void {
    this.tracks = [];
    this.nextId = 1;
    this.uniqueIdsSeen.clear();
  }

  getUniqueSessionCount(): number {
    return this.uniqueIdsSeen.size;
  }

  update(
    detections: RawAnimalDetection[],
    nowMs: number,
    identifiedThreshold: number,
  ): TrackedLiveAnimal[] {
    const matchedTrackIndices = new Set<number>();
    const updated: TrackedLiveAnimal[] = [];

    for (const det of detections) {
      let bestIdx = -1;
      let bestScore = this.iouThreshold;

      for (let i = 0; i < this.tracks.length; i += 1) {
        if (matchedTrackIndices.has(i)) continue;
        const track = this.tracks[i];
        const iou = computeIoU(track.bbox, det.bbox);
        const classBonus = track.rawClass === det.rawClass ? 0.12 : 0;
        if (iou + classBonus > bestScore) {
          bestScore = iou + classBonus;
          bestIdx = i;
        }
      }

      const status: 'identified' | 'uncertain' =
        det.confidence >= identifiedThreshold ? 'identified' : 'uncertain';

      if (bestIdx >= 0) {
        matchedTrackIndices.add(bestIdx);
        const prev = this.tracks[bestIdx];
        const a = this.smoothAlpha;
        const smoothedBox: [number, number, number, number] = [
          prev.bbox[0] * (1 - a) + det.bbox[0] * a,
          prev.bbox[1] * (1 - a) + det.bbox[1] * a,
          prev.bbox[2] * (1 - a) + det.bbox[2] * a,
          prev.bbox[3] * (1 - a) + det.bbox[3] * a,
        ];
        const smoothedConf = prev.confidence * 0.4 + det.confidence * 0.6;
        updated.push({
          ...prev,
          label: det.label,
          rawClass: det.rawClass,
          confidence: smoothedConf,
          bbox: smoothedBox,
          status: smoothedConf >= identifiedThreshold ? 'identified' : 'uncertain',
          lastSeenMs: nowMs,
        });
      } else {
        const trackId = this.nextId;
        this.nextId += 1;
        this.uniqueIdsSeen.add(trackId);
        updated.push({
          trackId,
          label: det.label,
          rawClass: det.rawClass,
          confidence: det.confidence,
          bbox: det.bbox,
          status,
          firstSeenMs: nowMs,
          lastSeenMs: nowMs,
        });
      }
    }

    // Retain unmatched tracks briefly to prevent flicker across skipped frames
    for (let i = 0; i < this.tracks.length; i += 1) {
      if (matchedTrackIndices.has(i)) continue;
      const track = this.tracks[i];
      if (nowMs - track.lastSeenMs <= this.maxAgeMs) {
        updated.push(track);
      }
    }

    this.tracks = updated.sort((a, b) => a.trackId - b.trackId);
    return this.tracks;
  }
}
