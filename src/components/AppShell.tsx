import React from 'react';
import { Camera, Clock, Home, ImagePlus, Settings, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import type { AppScreen } from '../types/faunexis';
import { FaunexisLogo } from './FaunexisLogo';

interface AppShellProps {
  activeScreen: AppScreen;
  onNavigate: (screen: AppScreen) => void;
  children: React.ReactNode;
}

const DESKTOP_LINKS: { id: AppScreen; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'upload', label: 'Identify' },
  { id: 'history', label: 'History' },
  { id: 'settings', label: 'Settings' },
];

const MOBILE_TABS: { id: AppScreen; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'live', label: 'Live', icon: Camera },
  { id: 'upload', label: 'Identify', icon: ImagePlus },
  { id: 'history', label: 'History', icon: Clock },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const AppShell: React.FC<AppShellProps> = ({ activeScreen, onNavigate, children }) => {
  const isOnline = useOnlineStatus();
  const isLiveFullscreen = activeScreen === 'live';

  if (isLiveFullscreen) {
    return (
      <div className="min-h-dvh bg-forest-950 text-white">
        {children}
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex flex-col bg-forest-50 text-ink-900">
      {/* Desktop Top Navigation Bar — strict 3-zone contract */}
      <header className="hidden md:block sticky top-0 z-30 border-b border-line bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-3.5">
          {/* Zone 1: Single-element brand wordmark */}
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="font-display text-lg font-semibold tracking-tight text-forest-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-forest-800"
          >
            FAUNEXIS AI
          </button>

          {/* Zone 2: 4 single-line text navigation links */}
          <nav aria-label="Primary navigation" className="flex items-center gap-7 text-sm font-medium">
            {DESKTOP_LINKS.map((link) => {
              const isActive =
                activeScreen === link.id ||
                (activeScreen === 'results' && link.id === 'upload');
              return (
                <button
                  key={link.id}
                  type="button"
                  onClick={() => onNavigate(link.id)}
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

          {/* Zone 3: 1 primary action */}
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

      {/* Mobile non-sticky brand bar (scrolls naturally so fixed height stays <= 15%) */}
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

      {/* Offline notice (inline flow, never inflating fixed mobile height) */}
      {!isOnline && (
        <div
          role="status"
          className="hidden md:flex items-center justify-center gap-2 border-b border-[#E5D3B3] bg-[#FDF7EC] px-4 py-2 text-xs font-medium text-[#78350F]"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Offline mode — cached live detection and local history stay available; detailed photo analysis requires internet.
        </div>
      )}

      {/* Main Content Area */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-24 pt-2 sm:px-6 md:pb-14 md:pt-8">
        {children}
      </main>

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-line bg-white/95 backdrop-blur-md pb-safe"
      >
        <div className="grid h-16 grid-cols-5 items-center">
          {MOBILE_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive =
              activeScreen === tab.id ||
              (activeScreen === 'results' && tab.id === 'history');
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onNavigate(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-1 transition-colors ${
                  isActive ? 'text-forest-800' : 'text-ink-500 hover:text-ink-900'
                }`}
              >
                <Icon className={`h-5 w-5 ${isActive ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} />
                <span className={`text-[11px] leading-none whitespace-nowrap ${isActive ? 'font-semibold' : 'font-medium'}`}>
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
