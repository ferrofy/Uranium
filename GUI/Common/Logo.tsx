import { normalizeHexColor, resolveProvider } from './providers'

interface LogoProps {
  provider: string
  size?: number
  className?: string
  tinted?: boolean
  color?: string
}

export function Logo({ provider, size = 18, className = '', tinted = false, color }: LogoProps) {
  const meta = resolveProvider(provider)
  if (meta.monochrome && tinted) {
    return (
      <span
        className={`u-logo-mask ${className}`.trim()}
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          backgroundColor: normalizeHexColor(color || meta.color, meta.color),
          WebkitMaskImage: `url("${meta.logo}")`,
          maskImage: `url("${meta.logo}")`,
        }}
      />
    )
  }
  return (
    <img
      src={meta.logo}
      alt=""
      width={size}
      height={size}
      className={`u-logo ${meta.monochrome ? 'u-logo-invert' : ''} ${className}`.trim()}
      draggable={false}
    />
  )
}
