import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'

interface ModalProps {
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
  accentColor?: string
  dismissable?: boolean
}

const CLOSE_MS = 130
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const openModalStack: symbol[] = []

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  wide = false,
  accentColor,
  dismissable = true,
}: ModalProps) {
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  const dialogRef = useRef<HTMLElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const dismissableRef = useRef(dismissable)
  dismissableRef.current = dismissable

  const requestClose = useCallback(() => {
    if (!dismissableRef.current || closingRef.current) return
    closingRef.current = true
    setClosing(true)
    timerRef.current = window.setTimeout(() => {
      onCloseRef.current()
    }, CLOSE_MS)
  }, [])

  useEffect(() => {
    const modalId = Symbol('modal')
    openModalStack.push(modalId)
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = dialogRef.current
    if (dialog && !dialog.contains(document.activeElement)) {
      const first = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
      ;(first || dialog).focus()
    }
    const onKey = (e: KeyboardEvent) => {
      if (openModalStack[openModalStack.length - 1] !== modalId) return
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return
        e.stopPropagation()
        e.preventDefault()
        requestClose()
        return
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null || el === document.activeElement)
        if (focusable.length === 0) {
          e.preventDefault()
          dialogRef.current.focus()
          return
        }
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const active = document.activeElement
        if (e.shiftKey) {
          if (!dialogRef.current.contains(active) || active === first || active === dialogRef.current) {
            e.preventDefault()
            last.focus()
          }
        } else if (!dialogRef.current.contains(active) || active === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      const idx = openModalStack.lastIndexOf(modalId)
      if (idx !== -1) openModalStack.splice(idx, 1)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      const prev = previousFocusRef.current
      if (prev && prev.isConnected) prev.focus()
    }
  }, [requestClose])

  return (
    <div
      className={`u-overlay ${closing ? 'u-closing' : ''}`.trim()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className={`u-modal ${wide ? 'u-modal-wide' : ''} ${closing ? 'u-closing' : ''}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={accentColor ? { borderColor: accentColor } : undefined}
      >
        <div className="u-modal-head">
          <div className="u-modal-title">
            <h2>{title}</h2>
            {subtitle && <span className="u-modal-sub">{subtitle}</span>}
          </div>
          <button
            type="button"
            className="u-icon-btn u-press"
            aria-label="Close"
            disabled={!dismissable}
            onClick={requestClose}
          >
            <X size={16} />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}
