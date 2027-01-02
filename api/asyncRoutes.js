// Express 4 ignores the promise an async handler returns, so an error thrown
// outside the handler's own try/catch left the request hanging unanswered.

function forwardRejection(handler) {
  if (typeof handler !== 'function') return handler
  return (req, res, next) => {
    const result = handler(req, res, next)
    if (typeof result?.catch === 'function') result.catch(next)
    return result
  }
}

/** Makes every route registered on `app` from here on pass async errors to next(). */
export function catchAsyncErrors(app) {
  for (const method of ['get', 'post', 'put', 'delete']) {
    const register = app[method].bind(app)
    // app.get('setting') has no handlers and goes through unchanged.
    app[method] = (path, ...handlers) => register(path, ...handlers.map(forwardRejection))
  }
}

/** Last in the chain: answers with the error's own 4xx status, or a 500. */
export function answerWithError(err, req, res, next) {
  if (res.headersSent) return next(err) // Express closes the connection
  const status = Number(err?.status || err?.statusCode)
  const isClientError = status >= 400 && status < 500
  console.error(`[error] ${req.method} ${req.path}:`, isClientError ? err.type || status : err)
  res.status(isClientError ? status : 500).json({
    error: isClientError ? 'The request could not be read' : 'Something went wrong. Please try again.',
  })
}
