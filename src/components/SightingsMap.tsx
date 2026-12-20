import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  APIProvider,
  Map as GoogleMap,
  Pin,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { AlertCircle, Calendar, ImagePlus, Loader2, MapPin, Search, ShieldCheck, Upload, X } from 'lucide-react';
import { formatIsoDate, getConservationTone } from '../lib/formatters';
import { CONSERVATION_STATUS_META } from '../lib/schemaLimits';
import { dedupeApprovedSightings } from '../lib/sightingsService';
import type { SightingReport } from '../types/faunexis';
import { SightingPhoto } from './SightingPhoto';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '';
const HAS_MAPS_KEY = Boolean(MAPS_API_KEY) && !MAPS_API_KEY.startsWith('MY_');
const ATTRIBUTION_IDS = ['gmp_mcp_codeassist_v1_aistudio'];
const DEFAULT_CENTER = { lat: 20.5937, lng: 78.9629 };

interface ProtectedZoneCircleProps {
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  selected?: boolean;
  onClick?: () => void;
}

const ProtectedZoneCircle: React.FC<ProtectedZoneCircleProps> = ({
  centerLat,
  centerLng,
  radiusMeters,
  selected = false,
  onClick,
}) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const circleRef = useRef<google.maps.Circle | null>(null);
  const onClickRef = useRef(onClick);
  onClickRef.current = onClick;

  useEffect(() => {
    if (!map || !mapsLib) return;
    const circle = new mapsLib.Circle({
      map,
      center: { lat: centerLat, lng: centerLng },
      radius: radiusMeters,
      strokeColor: selected ? '#78350F' : '#B45309',
      strokeOpacity: selected ? 0.95 : 0.8,
      strokeWeight: selected ? 2.5 : 1.5,
      fillColor: '#F59E0B',
      fillOpacity: selected ? 0.28 : 0.16,
      clickable: Boolean(onClickRef.current),
    });
    const listener = circle.addListener('click', () => {
      onClickRef.current?.();
    });
    circleRef.current = circle;

    return () => {
      listener.remove();
      circle.setMap(null);
      circleRef.current = null;
    };
  }, [map, mapsLib, centerLat, centerLng, radiusMeters, selected]);

  return null;
};

interface MapBoundsSyncProps {
  pointsKey: string;
  sightings: SightingReport[];
}

const MapBoundsSync: React.FC<MapBoundsSyncProps> = ({ pointsKey, sightings }) => {
  const map = useMap();
  const coreLib = useMapsLibrary('core');
  const lastKeyRef = useRef<string>('');
  const sightingsRef = useRef(sightings);
  sightingsRef.current = sightings;

  useEffect(() => {
    if (!map || !coreLib || !pointsKey || pointsKey === lastKeyRef.current) return;
    const list = sightingsRef.current;
    if (list.length === 0) return;
    lastKeyRef.current = pointsKey;

    if (list.length === 1) {
      const only = list[0];
      map.panTo({ lat: only.publicLat, lng: only.publicLng });
      map.setZoom(only.locationObfuscated ? 9 : 11);
      return;
    }

    const bounds = new coreLib.LatLngBounds();
    for (const item of list) {
      bounds.extend({ lat: item.publicLat, lng: item.publicLng });
    }
    map.fitBounds(bounds, 56);
    const currentZoom = map.getZoom();
    if (typeof currentZoom === 'number' && currentZoom > 11) {
      map.setZoom(11);
    }
  }, [map, coreLib, pointsKey]);

  return null;
};

interface PickerRecenterProps {
  lat: number | null;
  lng: number | null;
  isSensitive: boolean;
}

const PickerRecenter: React.FC<PickerRecenterProps> = ({ lat, lng, isSensitive }) => {
  const map = useMap();
  const lastCoordRef = useRef<string>('');

  useEffect(() => {
    if (!map || lat === null || lng === null) return;
    const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    if (key === lastCoordRef.current) return;
    lastCoordRef.current = key;
    map.panTo({ lat, lng });
    const z = map.getZoom();
    const targetZoom = isSensitive ? 9 : 11;
    if (typeof z !== 'number' || z < targetZoom) {
      map.setZoom(targetZoom);
    }
  }, [map, lat, lng, isSensitive]);

  return null;
};

export interface LocationPickerMapProps {
  lat: number | null;
  lng: number | null;
  isSensitive: boolean;
  onPick: (lat: number, lng: number) => void;
}

export const LocationPickerMap: React.FC<LocationPickerMapProps> = ({
  lat,
  lng,
  isSensitive,
  onPick,
}) => {
  if (!HAS_MAPS_KEY) {
    return (
      <div className="flex h-[220px] w-full flex-col items-center justify-center rounded-xl border border-line bg-forest-50 px-5 text-center text-xs text-ink-700">
        <MapPin className="h-5 w-5 text-forest-800" aria-hidden="true" />
        <p className="mt-2 font-medium text-ink-900">Map preview waiting for Google Maps key</p>
        <p className="mt-1 max-w-sm text-ink-500">
          Use “Use approximate device location” or enter coordinates below until the Google Maps key is loaded.
        </p>
      </div>
    );
  }

  return (
    <div className="h-[260px] w-full overflow-hidden rounded-xl border border-line bg-forest-100/60">
      <APIProvider apiKey={MAPS_API_KEY} libraries={['marker']} language="en">
        <GoogleMap
          mapId="DEMO_MAP_ID"
          defaultCenter={lat !== null && lng !== null ? { lat, lng } : DEFAULT_CENTER}
          defaultZoom={lat !== null && lng !== null ? (isSensitive ? 9 : 11) : 3}
          gestureHandling="cooperative"
          streetViewControl={false}
          fullscreenControl={false}
          mapTypeControl={false}
          internalUsageAttributionIds={ATTRIBUTION_IDS}
          onClick={(ev) => {
            const clicked = ev.detail.latLng;
            if (clicked) {
              onPick(clicked.lat, clicked.lng);
            }
          }}
        >
          <PickerRecenter lat={lat} lng={lng} isSensitive={isSensitive} />
          {lat !== null && lng !== null && isSensitive && (
            <ProtectedZoneCircle
              centerLat={lat}
              centerLng={lng}
              radiusMeters={15_000}
              selected
            />
          )}
          {lat !== null && lng !== null && !isSensitive && (
            <AdvancedMarker position={{ lat, lng }} title="Selected sighting area">
              <Pin background="#14452F" borderColor="#FFFFFF" glyphColor="#E7EFEA" />
            </AdvancedMarker>
          )}
        </GoogleMap>
      </APIProvider>
    </div>
  );
};

interface MapPhotoError {
  message: string;
  detail?: string;
}

interface SightingsMapProps {
  sightings: SightingReport[];
  loading: boolean;
  onReportClick: () => void;
  currentUserUid?: string | null;
  isVerifiedUser?: boolean;
  isAdmin?: boolean;
  photoBusyId?: string | null;
  photoBusyStage?: 'uploading' | 'saving' | null;
  checkingCloudId?: string | null;
  recoveringAll?: boolean;
  photoErrors?: Record<string, MapPhotoError>;
  onRetryPhoto?: (sighting: SightingReport) => void;
  onCheckCloudPhoto?: (sighting: SightingReport) => void;
  onReuploadPhoto?: (sighting: SightingReport) => void;
  onSignIn?: () => void;
}

export const SightingsMap: React.FC<SightingsMapProps> = ({
  sightings,
  loading,
  onReportClick,
  currentUserUid = null,
  isVerifiedUser = false,
  isAdmin = false,
  photoBusyId = null,
  photoBusyStage = null,
  checkingCloudId = null,
  recoveringAll = false,
  photoErrors = {},
  onRetryPhoto,
  onCheckCloudPhoto,
  onReuploadPhoto,
  onSignIn,
}) => {
  const [speciesQuery, setSpeciesQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [onlyProtected, setOnlyProtected] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = speciesQuery.trim().toLowerCase();
    return dedupeApprovedSightings(sightings).filter((item) => {
      if (onlyProtected && !item.locationObfuscated) return false;
      if (dateFrom && item.sightingDate < dateFrom) return false;
      if (dateTo && item.sightingDate > dateTo) return false;
      if (!q) return true;
      return (
        item.animalName.toLowerCase().includes(q) ||
        (item.scientificName && item.scientificName.toLowerCase().includes(q)) ||
        item.generalLocation.toLowerCase().includes(q)
      );
    });
  }, [sightings, speciesQuery, dateFrom, dateTo, onlyProtected]);

  const selectedSighting = useMemo(
    () => filtered.find((s) => s.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  );

  const pointsKey = useMemo(
    () => filtered.map((s) => `${s.id}:${s.publicLat}:${s.publicLng}`).join('|'),
    [filtered],
  );

  const hasActiveFilters = Boolean(speciesQuery.trim() || dateFrom || dateTo || onlyProtected);

  return (
    <div className="space-y-5">
      {/* Privacy Notice */}
      <div className="flex items-start gap-3 rounded-2xl border border-line bg-white px-4 py-3.5 text-xs leading-relaxed text-ink-700">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-forest-800" aria-hidden="true" />
        <p>
          Showing <strong>approved</strong> community sightings only. To protect threatened species and vulnerable habitats, sensitive sightings appear as an approximate shaded 15 km region with no pinpoint marker.
        </p>
      </div>

      {/* Filters */}
      <div className="rounded-2xl border border-line bg-white p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 items-end">
          <div className="lg:col-span-5">
            <label htmlFor="map-species-filter" className="block text-xs font-medium text-ink-500">
              Filter by species or region
            </label>
            <div className="relative mt-1.5">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
                aria-hidden="true"
              />
              <input
                id="map-species-filter"
                type="text"
                value={speciesQuery}
                onChange={(e) => setSpeciesQuery(e.target.value)}
                placeholder="e.g. Kingfisher, Tiger, Western Ghats…"
                className="min-h-[42px] w-full rounded-xl border border-line bg-forest-50/60 pl-9 pr-3 py-2 text-sm text-ink-900 placeholder:text-ink-400 focus:border-forest-700 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="lg:col-span-2">
            <label htmlFor="map-date-from" className="block text-xs font-medium text-ink-500">
              From date
            </label>
            <input
              id="map-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-line bg-forest-50/60 px-3 py-2 text-sm text-ink-900 focus:border-forest-700 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="lg:col-span-2">
            <label htmlFor="map-date-to" className="block text-xs font-medium text-ink-500">
              To date
            </label>
            <input
              id="map-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-line bg-forest-50/60 px-3 py-2 text-sm text-ink-900 focus:border-forest-700 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-2 lg:col-span-3">
            <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 text-xs font-medium text-ink-700">
              <input
                type="checkbox"
                checked={onlyProtected}
                onChange={(e) => setOnlyProtected(e.target.checked)}
                className="h-4 w-4 rounded border-line accent-forest-800"
              />
              Protected zones only
            </label>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setSpeciesQuery('');
                  setDateFrom('');
                  setDateTo('');
                  setOnlyProtected(false);
                }}
                className="inline-flex min-h-[36px] items-center gap-1 text-xs font-semibold text-forest-800 hover:text-forest-900 whitespace-nowrap"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs text-ink-500">
          <span className="tabular-nums">
            {loading
              ? 'Loading approved sightings…'
              : `${filtered.length} approved ${filtered.length === 1 ? 'sighting' : 'sightings'} shown`}
          </span>
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-forest-800" aria-hidden="true" />
              General sighting pin (~2 km)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="inline-block h-2.5 w-2.5 rounded-full border border-[#B45309] bg-[#F59E0B]/30"
                aria-hidden="true"
              />
              Protected species zone (~15 km)
            </span>
          </div>
        </div>
      </div>

      {/* Map + Selected Detail Panel */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        <div className="lg:col-span-8">
          {HAS_MAPS_KEY ? (
            <div className="h-[420px] sm:h-[480px] w-full overflow-hidden rounded-2xl border border-line bg-forest-100/60">
              <APIProvider apiKey={MAPS_API_KEY} libraries={['marker']} language="en">
                <GoogleMap
                  mapId="DEMO_MAP_ID"
                  defaultCenter={DEFAULT_CENTER}
                  defaultZoom={2}
                  gestureHandling="cooperative"
                  streetViewControl={false}
                  fullscreenControl
                  mapTypeControl
                  internalUsageAttributionIds={ATTRIBUTION_IDS}
                >
                  <MapBoundsSync pointsKey={pointsKey} sightings={filtered} />
                  {filtered.map((item) => {
                    const isSelected = selectedSighting?.id === item.id;
                    if (item.locationObfuscated) {
                      return (
                        <ProtectedZoneCircle
                          key={item.id}
                          centerLat={item.publicLat}
                          centerLng={item.publicLng}
                          radiusMeters={item.uncertaintyRadiusKm * 1000}
                          selected={isSelected}
                          onClick={() => setSelectedId(item.id)}
                        />
                      );
                    }
                    return (
                      <AdvancedMarker
                        key={item.id}
                        position={{ lat: item.publicLat, lng: item.publicLng }}
                        title={`${item.animalName} — ${item.generalLocation}`}
                        onClick={() => setSelectedId(item.id)}
                      >
                        <Pin
                          background={isSelected ? '#0D2B1D' : '#14452F'}
                          borderColor="#FFFFFF"
                          glyphColor="#E7EFEA"
                          scale={isSelected ? 1.2 : 1}
                        />
                      </AdvancedMarker>
                    );
                  })}
                </GoogleMap>
              </APIProvider>
            </div>
          ) : (
            <div className="flex h-[360px] w-full flex-col items-center justify-center rounded-2xl border border-line bg-white px-6 text-center">
              <MapPin className="h-7 w-7 text-forest-800" aria-hidden="true" />
              <p className="mt-3 font-display text-lg font-medium text-ink-900">
                Interactive map requires a Google Maps API key
              </p>
              <p className="mt-1.5 max-w-md text-sm text-ink-500">
                Ensure <span className="font-mono text-xs">VITE_GOOGLE_MAPS_API_KEY</span> is available in your environment and restart the server. Approved sightings remain browsable below.
              </p>
            </div>
          )}
        </div>

        {/* Selected Sighting Card */}
        <aside className="lg:col-span-4 rounded-2xl border border-line bg-white overflow-hidden">
          {selectedSighting ? (
            (() => {
              const meta = CONSERVATION_STATUS_META[selectedSighting.conservationStatus];
              const tone = getConservationTone(selectedSighting.conservationStatus);
              const isOwner = Boolean(currentUserUid && selectedSighting.reporterId === currentUserUid);
              const canRepairPhoto = Boolean(
                !selectedSighting.photoUrl && isVerifiedUser && (isOwner || isAdmin) && onReuploadPhoto,
              );
              const isPhotoBusy = photoBusyId === selectedSighting.id;
              const isCheckingCloud = checkingCloudId === selectedSighting.id;
              const selectedPhotoError = photoErrors[selectedSighting.id];
              return (
                <div>
                  <SightingPhoto
                    photoUrl={selectedSighting.photoUrl}
                    localPhotoDataUrl={selectedSighting.localPhotoDataUrl}
                    alt={selectedSighting.animalName}
                    className="aspect-4/3 w-full"
                    emptyLabel={
                      selectedSighting.hasLocalPhoto
                        ? 'Photo not uploaded to cloud yet'
                        : 'No shared photo attached'
                    }
                    showRetryOnError
                  />
                  <div className="p-5 space-y-3">
                    <div>
                      <h3 className="font-display text-xl font-semibold text-ink-900">
                        {selectedSighting.animalName}
                      </h3>
                      {selectedSighting.scientificName && (
                        <p className="text-sm italic text-ink-500">
                          {selectedSighting.scientificName}
                        </p>
                      )}
                    </div>

                    <p className="text-xs text-ink-500">
                      <span className={`font-semibold ${tone.text}`}>
                        {selectedSighting.conservationStatus !== 'UNAVAILABLE'
                          ? `${meta.label} (${selectedSighting.conservationStatus})`
                          : 'IUCN status unavailable'}
                      </span>
                    </p>

                    <dl className="space-y-2 border-t border-line pt-3 text-xs">
                      <div className="flex items-start gap-2 text-ink-700">
                        <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-400" aria-hidden="true" />
                        <span>{selectedSighting.generalLocation}</span>
                      </div>
                      <div className="flex items-start gap-2 text-ink-700">
                        <Calendar className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-400" aria-hidden="true" />
                        <span>
                          Observed {formatIsoDate(selectedSighting.sightingDate)} · Reported by{' '}
                          {selectedSighting.reporterName}
                        </span>
                      </div>
                    </dl>

                    {canRepairPhoto && (
                      <div className="space-y-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2.5 text-xs text-[#78350F]">
                        <p className="leading-relaxed">
                          {selectedSighting.localPhotoDataUrl
                            ? 'This photograph is stored only on this device. Upload it so everyone can see it on the Community map.'
                            : selectedSighting.hasLocalPhoto
                              ? 'The original photograph was submitted before cloud storage was active (or on another device/browser) and is not yet in cloud storage.'
                              : 'No photograph is linked to this sighting yet.'}
                          {!isAdmin
                            ? ' Uploading a photo will return this sighting to Pending review.'
                            : ''}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          {selectedSighting.localPhotoDataUrl && onRetryPhoto && (
                            <button
                              type="button"
                              disabled={recoveringAll || Boolean(photoBusyId) || Boolean(checkingCloudId)}
                              onClick={() => onRetryPhoto(selectedSighting)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#78350F] px-3 py-1 text-xs font-semibold text-white hover:bg-[#5C280B] disabled:opacity-50"
                            >
                              {isPhotoBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              {isPhotoBusy
                                ? photoBusyStage === 'saving'
                                  ? 'Saving…'
                                  : 'Uploading…'
                                : 'Upload saved photo'}
                            </button>
                          )}
                          {!selectedSighting.localPhotoDataUrl && onCheckCloudPhoto && (
                            <button
                              type="button"
                              disabled={recoveringAll || Boolean(photoBusyId) || Boolean(checkingCloudId)}
                              onClick={() => onCheckCloudPhoto(selectedSighting)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#F59E0B]/60 bg-white px-3 py-1 text-xs font-semibold text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-50"
                            >
                              {isCheckingCloud ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              {isCheckingCloud ? 'Checking…' : 'Check cloud'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={recoveringAll || Boolean(photoBusyId) || Boolean(checkingCloudId)}
                            onClick={() => onReuploadPhoto?.(selectedSighting)}
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#F59E0B]/60 bg-white px-3 py-1 text-xs font-semibold text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-50"
                          >
                            {isPhotoBusy && !selectedSighting.localPhotoDataUrl ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            {selectedSighting.localPhotoDataUrl
                              ? 'Replace photo'
                              : selectedSighting.hasLocalPhoto
                                ? 'Re-upload photo'
                                : 'Attach photo'}
                          </button>
                        </div>
                        {selectedPhotoError && (
                          <div
                            role="alert"
                            className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-2 text-[11px] leading-relaxed text-[#7F1D1D] space-y-1"
                          >
                            <p className="flex items-start gap-1.5">
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span>{selectedPhotoError.message}</span>
                            </p>
                            {selectedPhotoError.detail && (
                              <p className="pl-5 font-mono text-[10px] opacity-85 break-all">
                                {selectedPhotoError.detail}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {!selectedSighting.photoUrl && !canRepairPhoto && selectedSighting.hasLocalPhoto && (
                      <p className="text-xs leading-relaxed text-ink-500">
                        This sighting’s photograph has not been uploaded to cloud storage yet.
                        {!currentUserUid && onSignIn && (
                          <>
                            {' '}
                            <button
                              type="button"
                              onClick={onSignIn}
                              className="font-semibold text-forest-800 underline underline-offset-2 hover:text-forest-900"
                            >
                              Sign in
                            </button>{' '}
                            if you are the reporter or admin to upload it.
                          </>
                        )}
                      </p>
                    )}

                    {selectedSighting.locationObfuscated && (
                      <div className="flex items-start gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#78350F]">
                        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          Approximate {selectedSighting.uncertaintyRadiusKm} km region shown to protect sensitive wildlife.
                        </span>
                      </div>
                    )}

                    {selectedSighting.description && (
                      <p className="border-t border-line pt-3 text-sm leading-relaxed text-ink-700">
                        {selectedSighting.description}
                      </p>
                    )}
                  </div>
                </div>
              );
            })()
          ) : (
            <div className="px-6 py-12 text-center">
              <p className="font-display text-lg font-medium text-ink-900">
                {loading
                  ? 'Loading map records…'
                  : hasActiveFilters
                    ? 'No sightings match your filters'
                    : 'No approved sightings yet'}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-ink-500">
                {hasActiveFilters
                  ? 'Try clearing the species or date filters to view all approved community observations.'
                  : 'Verified community wildlife sightings will appear here once submitted and approved by an administrator.'}
              </p>
              {!hasActiveFilters && !loading && (
                <button
                  type="button"
                  onClick={onReportClick}
                  className="mt-5 min-h-[42px] rounded-xl bg-forest-800 px-4 py-2 text-xs font-semibold text-white hover:bg-forest-900 transition-colors"
                >
                  Report first sighting
                </button>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Approved Sightings List */}
      {filtered.length > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {filtered.map((item) => {
            const active = selectedSighting?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedId(item.id)}
                className={`group flex flex-col overflow-hidden rounded-2xl border bg-white text-left transition-colors ${
                  active ? 'border-forest-800 ring-1 ring-forest-800' : 'border-line hover:border-forest-700/50'
                }`}
              >
                <div className="relative w-full">
                  <SightingPhoto
                    photoUrl={item.photoUrl}
                    localPhotoDataUrl={item.localPhotoDataUrl}
                    alt={item.animalName}
                    compact
                    className="aspect-4/3 w-full"
                    imgClassName="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  {active && (
                    <span className="pointer-events-none absolute left-2.5 top-2.5 inline-flex items-center rounded-md bg-forest-800/95 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-white shadow-sm">
                      Selected
                    </span>
                  )}
                </div>
                <div className="p-3.5">
                  <p className="text-sm font-semibold text-ink-900 truncate">{item.animalName}</p>
                  <p className="mt-1 text-xs text-ink-500 truncate">
                    {item.generalLocation}
                  </p>
                  <p className="mt-1 text-xs text-ink-500 tabular-nums">
                    {formatIsoDate(item.sightingDate)}
                    {item.locationObfuscated ? ' · Protected zone' : ''}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
