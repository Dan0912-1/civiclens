// Renders a page to HTML at build time. Only scripts/prerender.mjs loads this;
// it is never shipped to the browser.
import { renderToString } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom/server'
import { AuthProvider } from './context/AuthContext'
import { ToastProvider } from './context/ToastContext'
import App, { preloadPage } from './App.jsx'

export { routeMeta, PUBLIC_PAGES, NOT_FOUND_META } from './lib/routeMeta'
export { socialTitle } from './lib/pageMeta'
export { TOPIC_SLUGS } from './lib/topicsMeta'

export async function renderPage(pathname) {
  await preloadPage(pathname)
  return renderToString(
    <StaticRouter location={pathname}>
      <AuthProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </AuthProvider>
    </StaticRouter>
  )
}
