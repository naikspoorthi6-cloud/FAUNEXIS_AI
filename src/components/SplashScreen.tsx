import React, { useEffect } from 'react';
import { FaunexisLogo } from './FaunexisLogo';

interface SplashScreenProps {
  onFinish: () => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({ onFinish }) => {
  useEffect(() => {
    const timer = window.setTimeout(onFinish, 1450);
    return () => window.clearTimeout(timer);
  }, [onFinish]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-forest-900 px-6 py-12 text-white"
      role="dialog"
      aria-label="FAUNEXIS AI Welcome"
    >
      <div />
      <div className="flex flex-col items-center text-center">
        <div className="rounded-3xl border border-white/15 bg-white/5 p-3">
          <FaunexisLogo className="h-20 w-20" />
        </div>
        <h1 className="mt-7 font-display text-4xl font-semibold tracking-tight text-white sm:text-5xl">
          FAUNEXIS AI
        </h1>
        <p className="mt-3 text-base text-white/80 tracking-wide">
          See Nature. Recognize Intelligence.
        </p>
      </div>

      <button
        type="button"
        onClick={onFinish}
        className="min-h-[44px] rounded-xl px-6 py-2.5 text-sm font-medium text-white/80 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white transition-colors"
      >
        Enter
      </button>
    </div>
  );
};
