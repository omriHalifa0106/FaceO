// src/components/ErrorBoundary.tsx — an unexpected error shows a way back instead
// of a white screen. Outside the providers, so the text is in both languages.
import { Component, type ReactNode } from 'react';

export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[FaceO] unexpected error', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center" role="alert">
        <p dir="rtl" className="font-semibold text-slate-800">משהו השתבש. טעינה מחדש בדרך כלל פותרת את זה.</p>
        <p dir="ltr" className="text-sm text-slate-600">Something went wrong. Reloading usually fixes it.</p>
        <button type="button" onClick={() => window.location.reload()} className="min-h-11 rounded-xl bg-teal-700 px-6 text-sm font-semibold text-white">
          טעינה מחדש · Reload
        </button>
      </div>
    );
  }
}
