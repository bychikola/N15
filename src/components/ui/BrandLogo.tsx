import { BRAND_ALT, BRAND_LOGO_HEIGHT, BRAND_LOGO_URL, BRAND_LOGO_WIDTH } from '@/lib/brand'

type BrandLogoProps = {
  /** Классы размера: высоту задаёт место, ширину считает пропорция файла */
  className?: string
  width?: number
  height?: number
  /** Логотип в шапке нужен сразу; в подвале можно отложить */
  loading?: 'eager' | 'lazy'
}

/**
 * Логотип N15 — один файл для шапки, подвала, главной, CRM и админки Payload.
 * Адрес и подпись берутся из src/lib/brand.json: замена знака в одном месте
 * меняет его на всей платформе.
 */
export function BrandLogo({ className, width, height, loading = 'eager' }: BrandLogoProps) {
  return (
    <img
      src={BRAND_LOGO_URL}
      alt={BRAND_ALT}
      width={width ?? BRAND_LOGO_WIDTH}
      height={height ?? BRAND_LOGO_HEIGHT}
      loading={loading}
      decoding="async"
      className={className}
    />
  )
}
