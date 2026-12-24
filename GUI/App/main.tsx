import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/index.css'
import '../Common/tokens.css'
import '../Common/common.css'
import '../Common/motion.css'
import { ErrorBoundary } from '../Common/ErrorBoundary'
import { App } from './App'

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  )
}
