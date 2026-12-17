import React, { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Compass,
  ExternalLink,
  Globe2,
  Loader2,
  Search,
  ShieldCheck,
  Trees,
} from 'lucide-react';
import { ConservationCard } from '../components/ConservationCard';
import { fetchConservationInfo } from '../lib/api';
import {
  CONSERVATION_GUIDELINES,
  CONSERVATION_ORGANIZATIONS,
  HABITAT_PROTECTION_POINTS,
  IUCN_ORDERED_CODES,
  MAJOR_THREATS_TO_WILDLIFE,
  RESPONSIBLE_PHOTOGRAPHY_POINTS,
  type GuidePoint,
} from '../lib/conservationGuides';
import { getConservationTone } from '../lib/formatters';
import { CONSERVATION_STATUS_META } from '../lib/schemaLimits';
import type { ConservationInfo } from '../types/faunexis';

interface ConservationScreenProps {
  onOpenSightings: () => void;
}

const SAMPLE_QUERIES = [
  'Panthera tigris',
  'Elephas maximus',
  'Chelonia mydas',
  'Alcedo atthis',
];

const GuideSection: React.FC<{
  id: string;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  subtitle: string;
  points: GuidePoint[];
}> = ({ id, icon: Icon, title, subtitle, points }) => (
  <section id={id} className="rounded-2xl border border-line bg-white p-6 sm:p-7">
    <div className="flex items-start gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-forest-100 text-forest-800">
        <Icon className="h-4.5 w-4.5" aria-hidden="true" />
      </div>
      <div>
        <h2 className="font-display text-xl font-semibold text-ink-900 sm:text-2xl">{title}</h2>
        <p className="mt-1 text-xs leading-relaxed text-ink-500">{subtitle}</p>
      </div>
    </div>
    <ol className="mt-5 divide-y divide-line">
      {points.map((point, idx) => (
        <li key={point.title} className="py-4 first:pt-0 last:pb-0">
          <div className="flex gap-4">
            <span className="font-mono text-xs font-medium text-forest-800 tabular-nums pt-0.5 shrink-0">
              {String(idx + 1).padStart(2, '0')}.
            </span>
            <div>
              <h3 className="text-sm font-semibold text-ink-900">{point.title}</h3>
              <p className="mt-1 text-sm leading-relaxed text-ink-700">{point.detail}</p>
            </div>
          </div>
        </li>
      ))}
    </ol>
  </section>
);

export const ConservationScreen: React.FC<ConservationScreenProps> = ({ onOpenSightings }) => {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ConservationInfo | null>(null);

  const runLookup = async (term: string) => {
    const trimmed = term.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchConservationInfo({ commonName: trimmed });
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not look up conservation status.');
      setResult(null);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-ink-900 sm:text-4xl">
            Wildlife Conservation
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-ink-500">
            Learn how extinction risk is assessed, look up live IUCN Red List records, and follow practical guidelines for protecting wildlife and habitats.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSightings}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-line bg-white px-4 py-2 text-sm font-semibold text-forest-800 hover:bg-forest-50 whitespace-nowrap transition-colors"
        >
          <Compass className="h-4 w-4" aria-hidden="true" />
          Open sighting map
        </button>
      </header>

      {/* Live IUCN Species Lookup */}
      <section className="rounded-2xl border border-line bg-white p-6 sm:p-7 space-y-5">
        <div>
          <h2 className="font-display text-xl font-semibold text-ink-900 sm:text-2xl">
            Check a species’ conservation status
          </h2>
          <p className="mt-1 text-xs text-ink-500">
            Queries live GBIF and iNaturalist records for official IUCN Red List categories. Scientific names give the most accurate match.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runLookup(query);
          }}
          className="flex flex-col gap-2.5 sm:flex-row"
        >
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              maxLength={100}
              placeholder="Enter common or scientific name (e.g. Panthera tigris, Snow Leopard)"
              aria-label="Species name to look up"
              className="min-h-[46px] w-full rounded-xl border border-line bg-forest-50/60 pl-10 pr-4 py-2.5 text-sm text-ink-900 placeholder:text-ink-400 focus:border-forest-700 focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Check status
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-ink-500">
          <span>Try a lookup:</span>
          {SAMPLE_QUERIES.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => {
                setQuery(name);
                void runLookup(name);
              }}
              className="italic font-medium text-forest-800 underline underline-offset-2 hover:text-forest-900"
            >
              {name}
            </button>
          ))}
        </div>

        {(loading || error || result) && (
          <ConservationCard
            info={result}
            loading={loading}
            error={error}
            onRetry={() => void runLookup(query)}
          />
        )}
      </section>

      {/* Endangered Species & IUCN Categories */}
      <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-forest-100 text-forest-800">
            <ShieldCheck className="h-4.5 w-4.5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="font-display text-xl font-semibold text-ink-900 sm:text-2xl">
              Understanding IUCN Red List categories
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-500">
              Species assessed as Vulnerable (VU), Endangered (EN), or Critically Endangered (CR) are formally classified as threatened with extinction. FAUNEXIS AI also masks exact locations for Near Threatened (NT) and Extinct in the Wild (EW) sightings.
            </p>
          </div>
        </div>
        <dl className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {IUCN_ORDERED_CODES.map((code) => {
            const meta = CONSERVATION_STATUS_META[code];
            const tone = getConservationTone(code);
            return (
              <div
                key={code}
                className={`rounded-xl border p-4 ${tone.surface} ${tone.border}`}
              >
                <dt className="flex items-baseline justify-between gap-2">
                  <span className={`text-sm font-semibold ${tone.text}`}>{meta.label}</span>
                  <span className={`font-mono text-xs font-medium ${tone.text} opacity-80`}>
                    {code}
                  </span>
                </dt>
                <dd className="mt-1.5 text-xs leading-relaxed text-ink-700">
                  {meta.description}
                </dd>
              </div>
            );
          })}
        </dl>
      </section>

      {/* Educational Guides */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 items-start">
        <GuideSection
          id="guidelines"
          icon={ShieldCheck}
          title="Wildlife conservation guidelines"
          subtitle="Simple everyday habits that keep wild animals safe when you share trails and parks."
          points={CONSERVATION_GUIDELINES}
        />
        <GuideSection
          id="photography"
          icon={Camera}
          title="Responsible wildlife photography"
          subtitle="Ethical field practices so every photograph puts the animal’s welfare first."
          points={RESPONSIBLE_PHOTOGRAPHY_POINTS}
        />
        <GuideSection
          id="habitats"
          icon={Trees}
          title="Habitat protection"
          subtitle="Healthy wildlife depends on intact forests, wetlands, grasslands, and waterways."
          points={HABITAT_PROTECTION_POINTS}
        />
        <GuideSection
          id="threats"
          icon={AlertTriangle}
          title="Major threats to wildlife"
          subtitle="Primary pressures driving biodiversity decline globally, as tracked by conservation science."
          points={MAJOR_THREATS_TO_WILDLIFE}
        />
      </div>

      {/* Wildlife Protection Organizations */}
      <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-forest-100 text-forest-800">
            <Globe2 className="h-4.5 w-4.5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="font-display text-xl font-semibold text-ink-900 sm:text-2xl">
              Wildlife protection organizations &amp; resources
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-500">
              Verified international bodies and open-science resources for deeper research, policy updates, and conservation action.
            </p>
          </div>
        </div>
        <div className="mt-5 divide-y divide-line">
          {CONSERVATION_ORGANIZATIONS.map((org) => (
            <div
              key={org.name}
              className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
            >
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-ink-900">
                  {org.name}{' '}
                  <span className="font-normal text-ink-500">· {org.focus}</span>
                </h3>
                <p className="mt-1 text-sm leading-relaxed text-ink-700">{org.description}</p>
              </div>
              <a
                href={org.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 text-xs font-semibold text-forest-800 hover:text-forest-900 underline underline-offset-2 whitespace-nowrap"
              >
                Visit site
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
