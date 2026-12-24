import { Component, type ErrorInfo, type ReactNode } from 'react'
import { getErrorMessage } from './format'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  message: string
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(error: unknown): State {
    const msg = getErrorMessage(error)
    return { hasError: true, message: msg === 'Action failed.' ? 'Unexpected UI error' : msg }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    void window.uranium?.call('workspaceReady').catch(() => {})
    console.error(error, info.componentStack)
  }

  render() {
    if (!this.state.hasError) return this.props.children
    return (
      <div className="u-error-screen">
        <div className="u-error-card">
          <img src="./uranium.png" width={40} height={40} alt="Uranium" />
          <h2>Something went wrong</h2>
          <p>{this.state.message}</p>
          <button
            type="button"
            className="u-btn u-btn-primary"
            onClick={() => this.setState({ hasError: false, message: '' })}
          >
            Reload view
          </button>
        </div>
      </div>
    )
  }
}
