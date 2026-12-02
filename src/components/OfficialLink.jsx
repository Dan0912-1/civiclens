import { Button } from './ui'
import styles from './OfficialLink.module.css'

// A link out to an official source (Congress.gov, a state legislature, a data
// provider). On the web it is a real <a target=_blank>, so it can be
// tab-reached, middle-clicked and copied. In the native app it opens in the
// in-app browser instead of handing the student to Safari or Chrome.
export async function openInAppBrowser(url) {
  try {
    const { Capacitor } = await import('@capacitor/core')
    if (Capacitor.isNativePlatform()) {
      const { Browser } = await import('@capacitor/browser')
      await Browser.open({ url, presentationStyle: 'popover' })
      return
    }
  } catch {}
  window.open(url, '_blank', 'noopener,noreferrer')
}

function isNative() {
  try { return Boolean(window.Capacitor?.isNativePlatform?.()) } catch { return false }
}

export default function OfficialLink({ href, children, variant = 'secondary', className = '', ...rest }) {
  return (
    <Button
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      variant={variant}
      iconEnd="external"
      className={className}
      onClick={event => {
        if (!isNative()) return
        event.preventDefault()
        openInAppBrowser(href)
      }}
      {...rest}
    >
      {children}
      {/* Native opens the in-app browser, not a tab. */}
      {!isNative() && <span className={styles.srOnly}> (opens in a new tab)</span>}
    </Button>
  )
}
