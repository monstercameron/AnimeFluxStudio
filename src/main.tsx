import './core/legacyStorage';
import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles.css';
import { StudioRoot } from './StudioRoot';
import { createClientLogger, installClientLogging } from './core/clientLog';
import { installRouter } from './studio/router';

installRouter();
installClientLogging();
const crashLog = createClientLogger('react');

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    crashLog.error('render.crashed', error, { componentStack: info.componentStack?.split('\n').slice(0, 8).join('\n') });
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 24, color: '#fca5a5', background: '#0b0e14', fontFamily: 'monospace' }}>
          <h2>AnimeFlux Runtime Error</h2>
          <pre style={{ whiteSpace: 'pre-wrap' }}>
            {this.state.error.message}
            {'\n\n'}
            {this.state.error.stack}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <StudioRoot />
    </ErrorBoundary>
  </React.StrictMode>
);
