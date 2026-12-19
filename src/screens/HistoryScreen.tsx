import React, { useMemo, useState } from 'react';
import { Bookmark, ImageOff, RefreshCw, ScanSearch, Search, Trash2, X } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatDetectionDate, getStatusTextClass } from '../lib/formatters';
import {
  BIOLOGICAL_CATEGORIES,
  type BiologicalCategory,
  type DetectionRecord,
} from '../types/faunexis';

interface HistoryScreenProps {
  records: DetectionRecord[];
  loading: boolean;
  initialCategory?: BiologicalCategory | 'All';
  onOpenRecord: (record: DetectionRecord) => void;
  onToggleBookmark: (record: DetectionRecord) => Promise<void>;
  onDeleteRecord: (record: DetectionRecord) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onGoToUpload: () => void;
  onRefreshHistory?: () => void;
}

export const HistoryScreen: React.FC<HistoryScreenProps> = ({
  records,
  loading,
  initialCategory = 'All',
  onOpenRecord,
  onToggleBookmark,
  onDeleteRecord,
  onClearHistory,
  onGoToUpload,
  onRefreshHistory,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'saved'>('all');
  const [categoryFilter, setCategoryFilter] = useState<BiologicalCategory | 'All'>(initialCategory);
  const [pendingDelete, setPendingDelete] = useState<DetectionRecord | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((rec) => {
      if (scopeFilter === 'saved' && !rec.isSaved) return false;
      if (categoryFilter !== 'All') {
        const matchesCat =
          rec.primaryCategory === categoryFilter ||
          rec.animals.some((a) => a.biologicalCategory === categoryFilter);
        if (!matchesCat) return false;
      }
      if (q) {
        const haystack = [
          rec.primaryName,
          rec.primaryCategory,
          rec.summaryMessage,
          rec.userNotes,
          ...rec.animals.flatMap((a) => [
            a.commonName,
            a.scientificName || '',
            a.species || '',
            a.breedOrSubspecies || '',
          ]),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [records, scopeFilter, categoryFilter, searchQuery]);

  const savedCount = records.filter((r) => r.isSaved).length;

  const handleDeleteOne = async () => {
    if (!pendingDelete) return;
    setBusy(true);
    try {
      await onDeleteRecord(pendingDelete);
    } finally {
      setBusy(false);
      setPendingDelete(null);
    }
  };

  const handleClearAll = async () => {
    setBusy(true);
    try {
      await onClearHistory();
    } finally {
      setBusy(false);
      setConfirmClear(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-ink-900 sm:text-4xl">
            Detection history
          </h1>
          <p className="mt-1.5 text-sm text-ink-500 tabular-nums">
            {records.length} {records.length === 1 ? 'entry' : 'entries'} · {savedCount} saved
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onRefreshHistory && (
            <button
              type="button"
              disabled={loading}
              onClick={onRefreshHistory}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-line bg-white px-4 py-2 text-sm font-medium text-ink-900 hover:bg-forest-50 disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </button>
          )}
          {records.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-line bg-white px-4 py-2 text-sm font-medium text-ink-700 hover:border-[#FECACA] hover:text-[#991B1B] whitespace-nowrap transition-colors"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Clear history
            </button>
          )}
        </div>
      </div>

      {records.length > 0 && (
        <div className="space-y-3">
          {/* Search + All/Saved segmented control */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search species, breed, or notes"
                aria-label="Search detection history"
                className="min-h-[44px] w-full rounded-xl border border-line bg-white pl-10 pr-10 text-sm text-ink-900 placeholder:text-ink-400 focus:border-forest-700 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-ink-400 hover:text-ink-900"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="inline-flex rounded-xl border border-line bg-white p-1 shrink-0">
              <button
                type="button"
                onClick={() => setScopeFilter('all')}
                className={`min-h-[36px] rounded-lg px-4 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  scopeFilter === 'all'
                    ? 'bg-forest-800 text-white'
                    : 'text-ink-700 hover:text-ink-900'
                }`}
              >
                All ({records.length})
              </button>
              <button
                type="button"
                onClick={() => setScopeFilter('saved')}
                className={`min-h-[36px] rounded-lg px-4 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  scopeFilter === 'saved'
                    ? 'bg-forest-800 text-white'
                    : 'text-ink-700 hover:text-ink-900'
                }`}
              >
                Saved ({savedCount})
              </button>
            </div>
          </div>

          {/* Category filter bar */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {(['All', ...BIOLOGICAL_CATEGORIES] as const).map((cat) => {
              const active = categoryFilter === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`min-h-[36px] rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'border-forest-800 bg-forest-100 text-forest-900 font-semibold'
                      : 'border-line bg-white text-ink-700 hover:bg-forest-50'
                  }`}
                >
                  {cat === 'All' ? 'All categories' : cat}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* List / Empty State */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-64 rounded-2xl border border-line bg-white p-4">
              <div className="h-40 rounded-xl bg-forest-100/70" />
              <div className="mt-3 h-4 w-2/3 rounded bg-forest-100/70" />
              <div className="mt-2 h-3 w-1/2 rounded bg-forest-100/50" />
            </div>
          ))}
        </div>
      ) : records.length === 0 ? (
        <div className="rounded-2xl border border-line bg-white px-6 py-14 text-center">
          <p className="font-display text-xl font-semibold text-ink-900">
            Your history is empty
          </p>
          <p className="mx-auto mt-2 max-w-md text-sm text-ink-500">
            Every photograph you analyze or save will appear here with its identification details, confidence score, and detection date.
          </p>
          <button
            type="button"
            onClick={onGoToUpload}
            className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 whitespace-nowrap transition-colors"
          >
            <ScanSearch className="h-4 w-4" aria-hidden="true" />
            Identify a photograph
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-line bg-white px-6 py-12 text-center">
          <p className="font-display text-lg font-semibold text-ink-900">
            No matching entries
          </p>
          <p className="mt-1.5 text-sm text-ink-500">
            Try clearing your search term or selecting a different category.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setScopeFilter('all');
              setCategoryFilter('All');
            }}
            className="mt-5 min-h-[44px] rounded-xl border border-line bg-white px-4 py-2 text-sm font-medium text-ink-900 hover:bg-forest-50 transition-colors"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((rec) => {
            const thumb = rec.photoUrl || rec.thumbnailDataUrl || rec.imageDataUrl;
            const brokenKey = `${rec.id}:${thumb || ''}`;
            const broken = brokenThumbs[brokenKey];
            return (
              <article
                key={rec.id}
                className="flex flex-col overflow-hidden rounded-2xl border border-line bg-white"
              >
                <button
                  type="button"
                  onClick={() => onOpenRecord(rec)}
                  className="group relative aspect-16/10 w-full overflow-hidden bg-forest-100/70 text-left"
                >
                  {thumb && !broken ? (
                    <img
                      src={thumb}
                      alt={rec.primaryName}
                      loading="eager"
                      referrerPolicy="no-referrer"
                      onError={() => setBrokenThumbs((prev) => ({ ...prev, [brokenKey]: true }))}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-ink-400">
                      <ImageOff className="h-6 w-6" aria-hidden="true" />
                      <span className="text-xs">
                        {rec.storageScope === 'cloud' ? 'No cloud photo' : 'No local photo'}
                      </span>
                    </div>
                  )}
                </button>

                <div className="flex flex-1 flex-col justify-between p-4">
                  <button
                    type="button"
                    onClick={() => onOpenRecord(rec)}
                    className="text-left"
                  >
                    <h2 className="text-base font-semibold text-ink-900 hover:text-forest-800 truncate transition-colors">
                      {rec.primaryName}
                    </h2>
                    <p className="mt-1 text-xs text-ink-500 tabular-nums truncate">
                      <span className={getStatusTextClass(rec.status)}>
                        {rec.primaryCategory !== 'None' ? rec.primaryCategory : 'No animal'}
                      </span>
                      {rec.animalCount > 0 && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span>{rec.primaryConfidence}%</span>
                        </>
                      )}
                      <span aria-hidden="true"> · </span>
                      <span>{formatDetectionDate(rec.createdAtMs)}</span>
                    </p>
                    {rec.userNotes && (
                      <p className="mt-2 text-xs text-ink-700 line-clamp-2">{rec.userNotes}</p>
                    )}
                  </button>

                  <div className="mt-4 flex items-center justify-between border-t border-line pt-2.5">
                    <span className="text-[11px] text-ink-400">
                      {rec.source === 'camera' ? 'Camera' : 'Upload'}
                      {rec.storageScope === 'cloud' ? ' · Cloud' : ' · Local'}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void onToggleBookmark(rec)}
                        aria-label={rec.isSaved ? 'Remove bookmark' : 'Save entry'}
                        className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                          rec.isSaved
                            ? 'text-forest-800 hover:bg-forest-100'
                            : 'text-ink-400 hover:bg-forest-50 hover:text-ink-900'
                        }`}
                      >
                        <Bookmark className={`h-4 w-4 ${rec.isSaved ? 'fill-current' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDelete(rec)}
                        aria-label={`Delete ${rec.primaryName}`}
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-400 hover:bg-[#FEF2F2] hover:text-[#991B1B] transition-colors"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Delete entry?"
        description={`Remove "${pendingDelete?.primaryName || 'this entry'}" and its locally stored photograph?`}
        confirmLabel="Delete"
        destructive
        busy={busy}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void handleDeleteOne()}
      />

      <ConfirmDialog
        open={confirmClear}
        title="Clear all detection history?"
        description="This permanently deletes every detection record in your history and all locally stored photographs."
        confirmLabel="Clear all"
        destructive
        busy={busy}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => void handleClearAll()}
      />
    </div>
  );
};
