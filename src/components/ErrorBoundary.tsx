import React from 'react';
import { formatFirestoreUserError } from '../lib/firebase';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: formatFirestoreUserError(error),
    };
  }

  componentDidCatch(error: Error): void {
    console.error('Unhandled application error:', error);
  }

  handleReload = () => {
    this.setState({ hasError: false, message: '' });
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-forest-50 flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-white border border-line rounded-2xl p-6 text-left">
            <h1 className="font-display text-2xl font-semibold text-ink-900">
              Something went wrong
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-ink-700">{this.state.message}</p>
            <button
              type="button"
              onClick={this.handleReload}
              className="mt-6 min-h-[44px] w-full rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 transition-colors"
            >
              Reload application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
