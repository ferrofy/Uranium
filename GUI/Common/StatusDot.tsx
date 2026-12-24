import { hexToRgba } from './providers'

interface StatusDotProps {
  color: string
  active?: boolean
  title?: string
  size?: number
  pulse?: boolean
}

export function StatusDot({ color, active = true, title, size = 7, pulse = false }: StatusDotProps) {
  const showRing = active || pulse
  const ringClass = pulse ? 'u-status-ring u-status-ring-fast' : 'u-status-ring u-status-ring-soft'

  return (
    <span className="u-status-wrap" title={title} style={{ width: size, height: size }}>
      {showRing && <span className={ringClass} style={{ borderColor: color }} aria-hidden="true" />}
      <i
        className={`u-status-dot ${pulse ? 'u-pulse' : ''}`.trim()}
        style={{
          width: size,
          height: size,
          backgroundColor: active ? color : '#525660',
          boxShadow: active ? `0 0 8px ${hexToRgba(color, 0.5)}` : 'none',
        }}
      />
    </span>
  )
}
