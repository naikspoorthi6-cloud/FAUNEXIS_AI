import React from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  Loader2,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { getConservationTone } from '../lib/formatters';
import { CONSERVATION_STATUS_META, isSafeHttpsUrl } from '../lib/schemaLimits';
import type { ConservationInfo, ConservationStatusCode } from '../types/faunexis';

interface ConservationCardProps {
  info: ConservationInfo | null;
  loading: boolean;
  error: string | null;
  generalThreats?: string[];
  protectionNotes?: string;
  uncertainIdentification?: boolean;
  onRetry?: () => void;
  onOpenGuide?: () => void;
}

function getStatusIcon(code: ConservationStatusCode) {
  switch (code) {
    case 'EX':
    case 'EW':
    case 'CR':
    case 'EN':
      return ShieldAlert;
    case 'VU':
    case 'NT':
      return AlertTriangle;
    case 'LC':
      return CheckCircle2;
    case 'DD':
    case 'NE':
    case 'UNAVAILABLE':
    default:
      return HelpCircle;
  }
}

export const ConservationCard: React.FC<ConservationCardProps> = ({
  info,
  loading,
  error,
  generalThreats,
  protectionNotes,
  uncertainIdentification,
  onRetry,
  onOpenGuide,
}) => {
  if (uncertainIdentification) {
    return (
      <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-semibold text-ink-900">
              Conservation status
            </h2>
            <p className="mt-1 text-xs text-ink-500">
              Verified against authoritative biodiversity databases when a species is confirmed.
            </p>
          </div>
          {onOpenGuide && (
            <button
              type="button"
              onClick={onOpenGuide}
              className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-forest-800 hover:text-forest-900 whitespace-nowrap shrink-0"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Conservation guide
            </button>
          )}
        </div>
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-line bg-forest-50 px-4 py-3.5 text-sm text-ink-700">
          <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-ink-500" aria-hidden="true" />
          <p>
            Conservation status cannot be verified until the species is reliably identified. Try uploading a clearer photograph or searching the species manually in the Conservation guide.
          </p>
        </div>
      </section>
    );
  }

  const code: ConservationStatusCode = info?.statusCode ?? 'UNAVAILABLE';
  const meta = CONSERVATION_STATUS_META[code];
  const tone = getConservationTone(code);
  const StatusIcon = getStatusIcon(code);
  const isVerified = Boolean(info && info.statusCode !== 'UNAVAILABLE' && info.assessmentSource);

  return (
    <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-semibold text-ink-900">
            Conservation status &amp; protection
          </h2>
          <p className="mt-1 text-xs text-ink-500">
            Checked automatically against public IUCN Red List records (never guessed).
          </p>
        </div>
        {onOpenGuide && (
          <button
            type="button"
            onClick={onOpenGuide}
            className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-forest-800 hover:text-forest-900 whitespace-nowrap shrink-0"
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            Conservation guide
          </button>
        )}
      </div>

      {loading ? (
        <div className="mt-5 flex items-center gap-3 rounded-xl border border-line bg-forest-50 px-4 py-4 text-sm text-ink-700">
          <Loader2 className="h-4 w-4 animate-spin text-forest-800 shrink-0" aria-hidden="true" />
          Checking IUCN Red List record via GBIF and iNaturalist…
        </div>
      ) : error ? (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3.5 text-sm text-[#78350F]">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>{error}</p>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-[36px] rounded-lg border border-[#F59E0B]/40 bg-white px-3 py-1.5 text-xs font-semibold text-[#78350F] hover:bg-[#FEF3C7] whitespace-nowrap"
            >
              Retry lookup
            </button>
          )}
        </div>
      ) : (
        <div className={`mt-5 rounded-xl border px-4 py-4 ${tone.surface} ${tone.border}`}>
          <div className="flex items-start gap-3">
            <StatusIcon className={`mt-0.5 h-5 w-5 shrink-0 ${tone.text}`} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <p className={`text-base font-semibold ${tone.text}`}>
                  {info?.statusLabel || meta.label}
                </p>
                {code !== 'UNAVAILABLE' && (
                  <span className={`font-mono text-xs font-medium ${tone.text} opacity-85`}>
                    IUCN {code}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-ink-700">{meta.description}</p>
              {info?.matchedScientificName && (
                <p className="mt-2 text-xs text-ink-500">
                  Matched taxon:{' '}
                  <span className="italic text-ink-900">{info.matchedScientificName}</span>
                  {info.matchedCommonName ? ` · ${info.matchedCommonName}` : ''}
                </p>
              )}
              <p className="mt-1 text-xs text-ink-500">
                {isVerified
                  ? `Source: ${info?.assessmentSource}${info?.authority ? ` · Authority: ${info.authority}` : ''}`
                  : 'No verified IUCN Red List status was returned automatically for this species name. Domestic breeds and broad groups are often not assessed on the IUCN Red List.'}
              </p>

              {info?.isSensitive && (
                <div className="mt-3 flex items-start gap-2 rounded-lg bg-white/75 px-3 py-2 text-xs text-ink-900">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#92400E]" aria-hidden="true" />
                  <span>
                    Location privacy applies: if you report this animal as a sighting, FAUNEXIS AI automatically hides exact coordinates and shows only an approximate 15 km region.
                  </span>
                </div>
              )}

              {(isSafeHttpsUrl(info?.sourceUrl) || isSafeHttpsUrl(info?.wikipediaUrl)) && (
                <div className="mt-3 flex flex-wrap items-center gap-4 text-xs font-semibold">
                  {isSafeHttpsUrl(info?.sourceUrl) && (
                    <a
                      href={info.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-forest-800 hover:text-forest-900 underline underline-offset-2"
                    >
                      View external record
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                  {isSafeHttpsUrl(info?.wikipediaUrl) && (
                    <a
                      href={info.wikipediaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-forest-800 hover:text-forest-900 underline underline-offset-2"
                    >
                      Wikipedia overview
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {info?.summary && (
        <div className="mt-5 border-t border-line pt-4">
          <h3 className="text-xs font-medium text-ink-500">Reference summary</h3>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-900">{info.summary}</p>
        </div>
      )}

      {((generalThreats && generalThreats.length > 0) || protectionNotes) && (
        <div className="mt-5 space-y-4 border-t border-line pt-4">
          {generalThreats && generalThreats.length > 0 && (
            <div>
              <h3 className="text-xs font-medium text-ink-500">
                Known threats (general reference)
              </h3>
              <ul className="mt-2 space-y-1.5 text-sm leading-relaxed text-ink-900 list-disc pl-5">
                {generalThreats.map((threat, idx) => (
                  <li key={idx}>{threat}</li>
                ))}
              </ul>
            </div>
          )}

          {protectionNotes && (
            <div>
              <h3 className="text-xs font-medium text-ink-500">
                Wildlife protection information (general reference)
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-900">{protectionNotes}</p>
            </div>
          )}

          <p className="text-xs text-ink-500">
            Note: General threat and protection summaries are generated as educational context. Always consult local conservation agencies or the IUCN Red List link above for official legal protection status.
          </p>
        </div>
      )}
    </section>
  );
};
