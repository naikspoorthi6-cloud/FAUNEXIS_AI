import type { AnalysisStatus } from '../types/faunexis';

export function formatDetectionDate(epochMs: number): string {
  try {
    const date = new Date(epochMs);
    const now = new Date();
    const sameYear = date.getFullYear() === now.getFullYear();
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date);
  } catch {
    return '';
  }
}

export function formatDetectionDateTime(epochMs: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(epochMs));
  } catch {
    return '';
  }
}

export function getStatusLabel(status: AnalysisStatus): string {
  switch (status) {
    case 'identified':
      return 'Animal Detected';
    case 'multiple_identified':
      return 'Multiple Animals Detected';
    case 'uncertain':
      return 'Identification Uncertain';
    case 'poor_quality':
      return 'Unclear Image';
    case 'no_animal':
    default:
      return 'No Animal Found';
  }
}

export function getStatusTextClass(status: AnalysisStatus): string {
  switch (status) {
    case 'identified':
    case 'multiple_identified':
      return 'text-[#166534]';
    case 'uncertain':
      return 'text-[#92400E]';
    case 'poor_quality':
    case 'no_animal':
    default:
      return 'text-ink-500';
  }
}
