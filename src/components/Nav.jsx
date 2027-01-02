import { useState, useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { isCurrentLink } from '../lib/navLinks'
import { useAuth } from '../context/AuthContext'
import AuthModal from './AuthModal.jsx'
import logoSrc from '../assets/logo.png'
import styles from './Nav.module.css'

const DESKTOP_LINKS = [
  { to: '/search', label: 'Search' },
  { to: '/ask', label: 'Ask' },
  { to: '/topics', label: 'Topics' },
  { to: '/classroom', label: 'Classrooms' },
  { to: '/about', label: 'About' },
]

export default function Nav() {
  const { pathname } = useLocation()
  const { user, signOut } = useAuth()
  const [showAuth, setShowAuth] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)

  // Auto-close auth modal when user signs in (e.g. after Google OAuth redirect)
  useEffect(() => {
    if (user) setShowAuth(false)
  }, [user])

  const initial = user?.email?.[0]?.toUpperCase() || '?'

  useEffect(() => { setMenuOpen(false) }, [pathname])

  useEffect(() => {
    function handleClick(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false)
      }
    }
    function handleEscape(e) {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    if (menuOpen) {
      document.addEventListener('mousedown', handleClick)
      document.addEventListener('keydown', handleEscape)
    }
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [menuOpen])

  // Real links (crawlable, open in a new tab, copyable). Clicking one closes
  // the menu; the pathname effect above also closes it after navigation.
  const close = () => setMenuOpen(false)

  return (
    <nav className={styles.nav}>
      <a href="#main-content" className={styles.skipLink}>Skip to main content</a>
      <div className={styles.inner}>

        {/* All items in one row with equal gap */}
        <div className={styles.row}>

          {/* Hamburger */}
          <div className={styles.menuWrap} ref={menuRef}>
            <button
              className={styles.hamburger}
              onClick={() => setMenuOpen(o => !o)}
              aria-label="Menu"
              aria-expanded={menuOpen}
            >
              <span className={`${styles.bar} ${menuOpen ? styles.barTop : ''}`} />
              <span className={`${styles.bar} ${menuOpen ? styles.barMid : ''}`} />
              <span className={`${styles.bar} ${menuOpen ? styles.barBot : ''}`} />
            </button>

            {menuOpen && (
              <div className={styles.dropdown}>
                <Link className={styles.dropItem} to="/" onClick={close}>Home</Link>
                <Link className={styles.dropItem} to="/search" onClick={close}>Search Bills</Link>
                <Link className={styles.dropItem} to="/ask" onClick={close}>
                  Ask About a Bill <span className={styles.newBadge}>New</span>
                </Link>
                <Link className={styles.dropItem} to="/topics" onClick={close}>Topics</Link>
                {user && (
                  <Link className={styles.dropItem} to="/bookmarks" onClick={close}>Saved Bills</Link>
                )}
                <Link className={styles.dropItem} to="/profile" onClick={close}>My Profile</Link>
                {user && (
                  <Link className={styles.dropItem} to="/settings" onClick={close}>Settings</Link>
                )}
                <div className={styles.dropDivider} />
                <Link className={styles.dropItem} to="/about" onClick={close}>About</Link>
                <Link className={styles.dropItem} to="/classroom" onClick={close}>Classrooms</Link>
                <div className={styles.dropDivider} />
                <Link className={styles.dropItem} to="/contact" onClick={close}>Contact Us</Link>
                <div className={styles.dropDivider} />
                <Link className={styles.dropItem} to="/privacy" onClick={close}>Privacy Policy</Link>
                <Link className={styles.dropItem} to="/terms" onClick={close}>Terms of Service</Link>
                <div className={styles.dropDivider} />
                {user ? (
                  <button
                    className={`${styles.dropItem} ${styles.dropItemDanger}`}
                    onClick={() => { setMenuOpen(false); signOut() }}
                  >
                    Sign out
                  </button>
                ) : (
                  <button className={styles.dropItem} onClick={() => { setMenuOpen(false); setShowAuth(true) }}>
                    Sign in
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Logo */}
          <Link className={styles.logo} to="/">
            <img src={logoSrc} alt="CapitolKey home" className={styles.logoIcon} />
            <span className={styles.logoText}>CapitolKey</span>
          </Link>

          {/* The main destinations, visible on desktop. Phones keep the menu;
              everything here is also in it. */}
          <div className={styles.desktopLinks}>
            {DESKTOP_LINKS.map(({ to, label }) => {
              const current = isCurrentLink(to, pathname)
              return (
                <Link
                  key={to}
                  to={to}
                  className={`${styles.link} ${current ? styles.active : ''}`}
                  aria-current={current ? 'page' : undefined}
                >
                  {label}
                </Link>
              )
            })}
          </div>

          {/* Auth — pushed to far right */}
          {/* data-nav-auth: scripts/prerender.mjs hides the signed-out buttons
              in /classroom's built HTML for visitors who may be signed in. */}
          <div className={styles.auth} data-nav-auth>
            {user ? (
              <>
                <Link
                  className={`${styles.link} ${pathname === '/bookmarks' ? styles.active : ''}`}
                  to="/bookmarks"
                  aria-current={pathname === '/bookmarks' ? 'page' : undefined}
                >
                  Saved
                </Link>
                <div className={styles.userPill}>{initial}</div>
              </>
            ) : (
              <>
                <button className={styles.signIn} onClick={() => setShowAuth(true)}>Sign in</button>
                <Link className={styles.cta} to="/profile">Get started</Link>
              </>
            )}
          </div>

        </div>
      </div>

      <AuthModal isOpen={showAuth} onClose={() => setShowAuth(false)} />
    </nav>
  )
}
