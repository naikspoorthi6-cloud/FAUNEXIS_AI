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

export function formatIsoDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  try {
    const [y, m, d] = iso.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  } catch {
    return iso;
  }
}

export function getConservationTone(code: string): {
  text: string;
  surface: string;
  border: string;
} {
  switch (code) {
    case 'EX':
    case 'EW':
    case 'CR':
      return { text: 'text-[#7F1D1D]', surface: 'bg-[#FEF2F2]', border: 'border-[#FECACA]' };
    case 'EN':
      return { text: 'text-[#9A3412]', surface: 'bg-[#FFF7ED]', border: 'border-[#FED7AA]' };
    case 'VU':
    case 'NT':
      return { text: 'text-[#92400E]', surface: 'bg-[#FFFBEB]', border: 'border-[#FDE68A]' };
    case 'LC':
      return { text: 'text-[#166534]', surface: 'bg-[#ECFDF3]', border: 'border-[#BBF7D0]' };
    case 'DD':
    case 'NE':
    case 'UNAVAILABLE':
    default:
      return { text: 'text-ink-700', surface: 'bg-forest-50', border: 'border-line' };
  }
}

export function getModerationMeta(status: string): {
  label: string;
  textClass: string;
  surfaceClass: string;
} {
  switch (status) {
    case 'approved':
      return {
        label: 'Approved',
        textClass: 'text-[#166534]',
        surfaceClass: 'bg-[#ECFDF3] border-[#BBF7D0]',
      };
    case 'rejected':
      return {
        label: 'Rejected',
        textClass: 'text-[#991B1B]',
        surfaceClass: 'bg-[#FEF2F2] border-[#FECACA]',
      };
    case 'pending':
    default:
      return {
        label: 'Pending review',
        textClass: 'text-[#92400E]',
        surfaceClass: 'bg-[#FFFBEB] border-[#FDE68A]',
      };
  }
}
