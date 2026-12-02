import { useEffect, useRef, useState } from 'react'
import { useToast } from '../context/ToastContext'
import {
  Button, IconButton, Chip, Tag, Card, Field, Input, SegmentedControl,
  Dialog, Skeleton, EmptyState, ErrorState, Icon, ICON_NAMES,
} from '../components/ui'
import styles from './UiDemo.module.css'

// /__ui — the component sheet. Not linked from anywhere, noindex (meta tag
// here, X-Robots-Tag in vercel.json, Disallow in robots.txt). Shows each
// component in each state; holds no bill data.

const TOPICS = ['education', 'environment', 'economy', 'healthcare', 'technology', 'housing', 'immigration', 'civil_rights', 'community']

function Section({ title, children }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      {children}
    </section>
  )
}

export default function UiDemo() {
  const { showToast } = useToast()
  const [segment, setSegment] = useState('federal')
  const [chip, setChip] = useState('All')
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [dialog, setDialog] = useState(null)
  // Keep the variant while the exit animation plays after close.
  const lastDialog = useRef('dialog')
  if (dialog) lastDialog.current = dialog
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, nofollow'
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [])

  function submit(e) {
    e.preventDefault()
    if (value.trim().length < 2) { setError('Type at least 2 characters.'); return }
    setError('')
    setLoading(true)
    setTimeout(() => setLoading(false), 1500)
  }

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <h1 className={styles.heading}>UI kit</h1>
        <p className={styles.lead}>Components in src/components/ui, built only on the tokens in src/index.css.</p>

        <Section title="Button">
          {['primary', 'secondary', 'quiet', 'destructive'].map(v => (
            <div key={v} className={styles.row}>
              <Button variant={v} size="sm">Save bill</Button>
              <Button variant={v}>Save bill</Button>
              <Button variant={v} size="lg">Save bill</Button>
              <Button variant={v} iconStart="bookmark">Save bill</Button>
              <Button variant={v} loading>Saving</Button>
              <Button variant={v} disabled>Unavailable</Button>
            </div>
          ))}
          <div className={`${styles.row} ${styles.dark}`}>
            <Button variant="primary" inverse>Get started</Button>
            <Button variant="secondary" inverse>Search bills</Button>
            <Button variant="quiet" inverse>Not now</Button>
          </div>
          <div className={styles.row}>
            <Button variant="secondary" to="/__ui" iconEnd="arrowRight">A link that looks like a button</Button>
          </div>
        </Section>

        <Section title="IconButton">
          <div className={styles.row}>
            <IconButton icon="share" label="Share" size="sm" />
            <IconButton icon="share" label="Share" />
            <IconButton icon="share" label="Share" size="lg" />
            <IconButton icon="bookmark" label="Save" variant="secondary" />
            <IconButton icon="close" label="Close" variant="primary" />
            <IconButton icon="close" label="Close" disabled />
          </div>
        </Section>

        <Section title="Chip and Tag">
          <div className={styles.row}>
            {['All', 'House', 'Senate'].map(c => (
              <Chip key={c} selected={chip === c} onClick={() => setChip(c)}>{c}</Chip>
            ))}
            <Chip to="/__ui">As a link</Chip>
            <Chip icon="search">With icon</Chip>
          </div>
          <div className={styles.row}>
            <Tag>Neutral</Tag>
            <Tag tone="navy">Navy</Tag>
            <Tag tone="brass">Brass</Tag>
            <Tag tone="success" dot>Passed</Tag>
            <Tag tone="warning" dot>In committee</Tag>
            <Tag tone="error" dot>Failed</Tag>
            <Tag tone="house">House</Tag>
            <Tag tone="senate">Senate</Tag>
            <Tag style={{ color: 'var(--tag-education)' }} icon="education">Education</Tag>
          </div>
        </Section>

        <Section title="Card">
          <div className={styles.cards}>
            <Card variant="plain"><strong>Plain</strong><p>White surface, hairline border.</p></Card>
            <Card variant="ruled"><strong>Ruled</strong><p>Plain plus the navy top rule.</p></Card>
            <Card variant="raised"><strong>Raised</strong><p>For things that float.</p></Card>
          </div>
        </Section>

        <Section title="Field">
          <form className={styles.form} onSubmit={submit} noValidate>
            <Field label="Search bills" hint="A topic, a keyword or a bill number." error={error}>
              <Input
                icon="search"
                value={value}
                onChange={e => { setValue(e.target.value); if (error && e.target.value.trim().length >= 2) setError('') }}
                placeholder="e.g. student loans"
              />
            </Field>
            <Button type="submit" variant="primary" loading={loading}>Search</Button>
          </form>
        </Section>

        <Section title="SegmentedControl">
          <SegmentedControl
            label="Jurisdiction"
            value={segment}
            onChange={setSegment}
            options={[{ value: 'federal', label: 'Federal' }, { value: 'state', label: 'State' }]}
          />
        </Section>

        <Section title="Toast and inline confirmation">
          <div className={styles.row}>
            <Button onClick={() => showToast('Bill saved to bookmarks')}>Show toast</Button>
            <Button onClick={() => showToast('Could not save bookmark', 'error')}>Show error toast</Button>
            <Button
              iconStart={copied ? 'check' : 'copy'}
              onClick={() => { setCopied(true); setTimeout(() => setCopied(false), 2000) }}
            >
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
        </Section>

        <Section title="Dialog and Sheet">
          <div className={styles.row}>
            <Button onClick={() => setDialog('dialog')}>Open dialog</Button>
            <Button onClick={() => setDialog('sheet')}>Open sheet</Button>
          </div>
          <Dialog
            open={Boolean(dialog)}
            variant={lastDialog.current}
            onClose={() => setDialog(null)}
            title={lastDialog.current === 'sheet' ? 'A sheet' : 'A dialog'}
            description="Escape, the close button or the backdrop closes it."
            footer={
              <>
                <Button variant="quiet" onClick={() => setDialog(null)}>Cancel</Button>
                <Button variant="primary" onClick={() => setDialog(null)}>Done</Button>
              </>
            }
          >
            <p>Focus moves in on open and returns to the button that opened it.</p>
          </Dialog>
        </Section>

        <Section title="Skeleton">
          <Card variant="plain">
            <Skeleton width="40%" />
            <Skeleton height="28px" width="80%" style={{ margin: 'var(--space-3) 0' }} />
            <Skeleton lines={3} />
          </Card>
        </Section>

        <Section title="EmptyState and ErrorState">
          <div className={styles.cards}>
            <Card variant="plain" padding="none">
              <EmptyState
                icon="bookmark"
                title="No saved bills yet"
                body="Bookmark a bill to track it here."
                action={<Button variant="primary">Browse bills</Button>}
              />
            </Card>
            <Card variant="plain" padding="none">
              <ErrorState title="Search is unavailable" body="Check your connection and try again." onRetry={() => {}} />
            </Card>
          </div>
        </Section>

        <Section title="Icon">
          <div className={styles.icons}>
            {ICON_NAMES.map(name => (
              <span key={name} className={styles.iconCell}>
                <Icon name={name} size={24} />
                <code>{name}</code>
              </span>
            ))}
          </div>
          <p className={styles.note}>Topic icons: {TOPICS.join(', ')}.</p>
        </Section>
      </div>
    </main>
  )
}
