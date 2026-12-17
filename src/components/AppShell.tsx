import React, { useState } from 'react';
import {
  BookOpen,
  Camera,
  Clock,
  Home,
  ImagePlus,
  MapPin,
  Menu,
  Settings,
  Shield,
  WifiOff,
  X,
} from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import type { AppScreen, SightingsTab } from '../types/faunexis';
import { FaunexisLogo } from './FaunexisLogo';

interface AppShellProps {
  activeScreen: AppScreen;
  isAdmin: boolean;
  onNavigate: (screen: AppScreen) => void;
  onOpenSightingsTab: (tab: SightingsTab) => void;
  children: React.ReactNode;
}

const DESKTOP_LINKS: { id: AppScreen; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'upload', label: 'Identify' },
  { id: 'sightings', label: 'Sightings' },
  { id: 'conservation', label: 'Conservation' },
  { id: 'settings', label: 'Settings' },
];

export const AppShell: React.FC<AppShellProps> = ({
  activeScreen,
  isAdmin,
  onNavigate,
  onOpenSightingsTab,
  children,
}) => {
  const isOnline = useOnlineStatus();
  const [moreOpen, setMoreOpen] = useState(false);
  const isLiveFullscreen = activeScreen === 'live';

  if (isLiveFullscreen) {
    return <div className="min-h-dvh bg-forest-950 text-white">{children}</div>;
  }

  const isMoreActive =
    activeScreen === 'history' ||
    activeScreen === 'conservation' ||
    activeScreen === 'settings';

  const handleMoreNav = (screen: AppScreen) => {
    setMoreOpen(false);
    onNavigate(screen);
  };

  return (
    <div className="min-h-dvh flex flex-col bg-forest-50 text-ink-900">
      {/* Desktop Top Navigation Bar — 3-zone contract */}
      <header className="hidden md:block sticky top-0 z-30 border-b border-line bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-3.5">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="font-display text-lg font-semibold tracking-tight text-forest-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-forest-800"
          >
            FAUNEXIS AI
          </button>

          <nav aria-label="Primary navigation" className="flex items-center gap-7 text-sm font-medium">
            {DESKTOP_LINKS.map((link) => {
              const isActive =
                activeScreen === link.id ||
                (activeScreen === 'results' && link.id === 'upload') ||
                (activeScreen === 'history' && link.id === 'home');
              return (
                <button
                  key={link.id}
                  type="button"
                  onClick={() =>
                    link.id === 'sightings' ? onOpenSightingsTab('map') : onNavigate(link.id)
                  }
                  className={`relative py-1 whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-forest-800 ${
                    isActive
                      ? 'text-forest-900 font-semibold'
                      : 'text-ink-500 hover:text-ink-900'
                  }`}
                >
                  {link.label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-forest-800"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('live')}
              className="inline-flex min-h-[40px] items-center justify-center rounded-xl bg-forest-800 px-4 py-2 text-sm font-semibold text-white hover:bg-forest-900 whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-800"
            >
              Live Detection
            </button>
          </div>
        </div>
      </header>

      {/* Mobile non-sticky brand bar */}
      <div className="flex md:hidden items-center justify-between px-4 pt-safe pb-2">
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="inline-flex min-h-[44px] items-center gap-2.5 text-left"
        >
          <FaunexisLogo className="h-8 w-8 shrink-0" />
          <span className="font-display text-lg font-semibold tracking-tight text-forest-900 whitespace-nowrap">
            FAUNEXIS AI
          </span>
        </button>
        {!isOnline && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#92400E]">
            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            Offline
          </span>
        )}
      </div>

      {/* Offline notice (desktop inline flow) */}
      {!isOnline && (
        <div
          role="status"
          className="hidden md:flex items-center justify-center gap-2 border-b border-[#E5D3B3] bg-[#FDF7EC] px-4 py-2 text-xs font-medium text-[#78350F]"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Offline mode — cached live detection and local history stay available; detailed photo analysis, conservation lookup, and sightings require internet.
        </div>
      )}

      {/* Main Content Area */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-24 pt-2 sm:px-6 md:pb-14 md:pt-8">
        {children}
      </main>

      {/* Quiet Desktop Footer */}
      <footer className="hidden md:block border-t border-line bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-6 px-6 py-4 text-xs text-ink-500">
          <span>FAUNEXIS AI · Wildlife Identification &amp; Conservation Platform</span>
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="hover:text-ink-900 transition-colors"
            >
              History
            </button>
            <button
              type="button"
              onClick={() => onOpenSightingsTab('report')}
              className="hover:text-ink-900 transition-colors"
            >
              Report sighting
            </button>
            <button
              type="button"
              onClick={() => onNavigate('conservation')}
              className="hover:text-ink-900 transition-colors"
            >
              Conservation guide
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => onOpenSightingsTab('moderation')}
                className="hover:text-ink-900 transition-colors"
              >
                Moderation
              </button>
            )}
          </div>
        </div>
      </footer>

      {/* Mobile "More" Drawer */}
      {moreOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex flex-col justify-end">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMoreOpen(false)}
            className="absolute inset-0 bg-forest-950/50 backdrop-blur-[1px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="More sections"
            className="relative rounded-t-3xl border-t border-line bg-white px-5 pb-safe pt-4 shadow-xl"
          >
            <div className="flex items-center justify-between pb-3 border-b border-line">
              <span className="font-display text-base font-semibold text-ink-900">More</span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Close menu"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-ink-500 hover:bg-forest-50 hover:text-ink-900"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>
            <div className="py-2 divide-y divide-line">
              <button
                type="button"
                onClick={() => handleMoreNav('history')}
                className="flex min-h-[48px] w-full items-center gap-3 py-2.5 text-left text-sm font-medium text-ink-900"
              >
                <Clock className="h-4.5 w-4.5 text-forest-800" aria-hidden="true" />
                Detection history
              </button>
              <button
                type="button"
                onClick={() => handleMoreNav('conservation')}
                className="flex min-h-[48px] w-full items-center gap-3 py-2.5 text-left text-sm font-medium text-ink-900"
              >
                <BookOpen className="h-4.5 w-4.5 text-forest-800" aria-hidden="true" />
                Wildlife conservation guide
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenSightingsTab('moderation');
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 py-2.5 text-left text-sm font-medium text-ink-900"
                >
                  <Shield className="h-4.5 w-4.5 text-forest-800" aria-hidden="true" />
                  Sighting moderation
                </button>
              )}
              <button
                type="button"
                onClick={() => handleMoreNav('settings')}
                className="flex min-h-[48px] w-full items-center gap-3 py-2.5 text-left text-sm font-medium text-ink-900"
              >
                <Settings className="h-4.5 w-4.5 text-forest-800" aria-hidden="true" />
                Settings &amp; privacy
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-line bg-white/95 backdrop-blur-md pb-safe"
      >
        <div className="grid h-16 grid-cols-5 items-center">
          {(
            [
              { id: 'home', label: 'Home', icon: Home },
              { id: 'live', label: 'Live', icon: Camera },
              { id: 'upload', label: 'Identify', icon: ImagePlus },
              { id: 'sightings', label: 'Sightings', icon: MapPin },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const isActive =
              activeScreen === tab.id ||
              (activeScreen === 'results' && tab.id === 'upload');
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() =>
                  tab.id === 'sightings' ? onOpenSightingsTab('map') : onNavigate(tab.id)
                }
                aria-current={isActive ? 'page' : undefined}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-1 transition-colors ${
                  isActive ? 'text-forest-800' : 'text-ink-500 hover:text-ink-900'
                }`}
              >
                <Icon className={`h-5 w-5 ${isActive ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} />
                <span
                  className={`text-[11px] leading-none whitespace-nowrap ${
                    isActive ? 'font-semibold' : 'font-medium'
                  }`}
                >
                  {tab.label}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-expanded={moreOpen}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-1 transition-colors ${
              isMoreActive || moreOpen ? 'text-forest-800' : 'text-ink-500 hover:text-ink-900'
            }`}
          >
            <Menu
              className={`h-5 w-5 ${isMoreActive || moreOpen ? 'stroke-[2.25]' : 'stroke-[1.75]'}`}
            />
            <span
              className={`text-[11px] leading-none whitespace-nowrap ${
                isMoreActive || moreOpen ? 'font-semibold' : 'font-medium'
              }`}
            >
              More
            </span>
          </button>
        </div>
      </nav>
    </div>
  );
};
