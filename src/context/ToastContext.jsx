import { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react'
import Toast, { ToastRegion } from '../components/ui/Toast.jsx'

const ToastContext = createContext(null)

export function useToast() {
  return useContext(ToastContext)
}

const VISIBLE_MS = 3000
// Fallback if animationend never fires (tab hidden, animations off): a bit
// longer than --dur-toast-out.
const EXIT_FALLBACK_MS = 250

export function ToastProvider({ children }) {
  // { id, message, type, leaving }
  const [toast, setToast] = useState(null)
  const timerRef = useRef(null)
  const exitRef = useRef(null)
  const idRef = useRef(0)

  const clearTimers = () => {
    clearTimeout(timerRef.current)
    clearTimeout(exitRef.current)
    timerRef.current = null
    exitRef.current = null
  }

  const remove = useCallback(() => {
    clearTimers()
    setToast(null)
  }, [])

  // Start the exit animation; the toast unmounts when it ends.
  const dismiss = useCallback(() => {
    clearTimeout(timerRef.current)
    setToast(t => (t && !t.leaving ? { ...t, leaving: true } : t))
    clearTimeout(exitRef.current)
    exitRef.current = setTimeout(remove, EXIT_FALLBACK_MS)
  }, [remove])

  const showToast = useCallback((message, type = 'success') => {
    clearTimers()
    idRef.current += 1
    setToast({ id: idRef.current, message, type, leaving: false })
    timerRef.current = setTimeout(dismiss, VISIBLE_MS)
  }, [dismiss])

  useEffect(() => clearTimers, [])

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <ToastRegion>
        {toast && (
          <Toast
            key={toast.id}
            message={toast.message}
            type={toast.type}
            leaving={toast.leaving}
            onDismiss={dismiss}
            onExited={remove}
          />
        )}
      </ToastRegion>
    </ToastContext.Provider>
  )
}
