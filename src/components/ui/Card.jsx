import { forwardRef } from 'react'
import styles from './Card.module.css'

// Card — variant: plain | ruled | raised; padding: none | sm | md | lg.
// `as` picks the element (div, article, section, li ...).
const Card = forwardRef(function Card(
  { as: Tag = 'div', variant = 'plain', padding = 'lg', interactive = false, className = '', children, ...rest },
  ref,
) {
  const cls = [
    styles.card,
    variant !== 'plain' && styles[variant],
    styles[`pad_${padding}`],
    interactive && styles.interactive,
    className,
  ].filter(Boolean).join(' ')
  return <Tag ref={ref} className={cls} {...rest}>{children}</Tag>
})

export default Card
