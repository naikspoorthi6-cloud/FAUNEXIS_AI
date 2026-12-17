import type { AnalysisResponse, LiveDetectionHint } from '../types/faunexis';
import { sanitizeAnalysisResponse } from './schemaLimits';

export interface AnalyzeImageRequest {
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  liveHints?: LiveDetectionHint[];
}

export async function analyzeAnimalImage(
  payload: AnalyzeImageRequest,
  signal?: AbortSignal,
): Promise<AnalysisResponse> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error(
      'You are currently offline. Detailed image analysis requires an internet connection, while live camera detection continues to work on-device once loaded.',
    );
  }

  let response: Response;
  try {
    response = await fetch('/api/analyze-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Analysis was cancelled.');
    }
    throw new Error(
      'Could not reach the FAUNEXIS AI analysis service. Please check your connection and try again.',
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Unexpected server response (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    const message =
      (data as { error?: string })?.error ||
      `Image analysis failed (HTTP ${response.status}). Please try again.`;
    throw new Error(message);
  }

  return sanitizeAnalysisResponse(data);
}
