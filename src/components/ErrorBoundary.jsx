import { Component } from 'react'
import Icon from './ui/Icon.jsx'

export default class ErrorBoundary extends Component {
  state = { hasError: false }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  // The route-level boundary passes the current pathname as resetKey. Without
  // it, one crashed page left every other page on "Something went wrong" until
  // a full reload, even after the user tapped the nav to go somewhere else.
  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false })
    }
  }

  componentDidCatch(error, info) {
    console.error('ErrorBoundary caught:', error, info.componentStack)
    // Dynamic import keeps the Sentry SDK out of the entry chunk (it's
    // initialized lazily in main.jsx). By the time a render error occurs,
    // the chunk is almost certainly loaded — this resolves from module cache.
    import('@sentry/react')
      .then((Sentry) => {
        Sentry.captureException(error, { contexts: { react: { componentStack: info.componentStack } } })
      })
      .catch(() => {})
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--parchment)',
          padding: 'var(--space-6)',
        }}>
          <div role="alert" aria-live="assertive" style={{ textAlign: 'center', maxWidth: 360 }}>
            <Icon name="alert" size={40} style={{ display: 'block', margin: '0 auto var(--space-4)', opacity: 0.5 }} />
            <h2 style={{
              fontFamily: 'var(--font-display)',
              fontSize: 'var(--text-xl)',
              fontWeight: 400,
              color: 'var(--navy)',
              marginBottom: 'var(--space-2)',
            }}>
              Something went wrong
            </h2>
            <p style={{
              color: 'var(--text-muted)',
              fontSize: 'var(--text-base)',
              lineHeight: 1.6,
              marginBottom: 'var(--space-5)',
            }}>
              Oops, something unexpected happened. Let's get you back on track.
            </p>
            <button
              onClick={() => {
                this.setState({ hasError: false })
                window.location.href = '/'
              }}
              style={{
                background: 'var(--navy)',
                color: 'var(--white)',
                fontWeight: 700,
                fontSize: 'var(--text-base)',
                padding: 'var(--space-3) var(--space-6)',
                borderRadius: 'var(--radius-control)',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              Restart app
            </button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
