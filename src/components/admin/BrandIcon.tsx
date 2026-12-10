'use client'

import { BRAND_LOGO_URL, BRAND_NAME } from '@/lib/brand'

/**
 * Значок в навигации админки Payload — тот же фирменный файл N15 из заявки
 * Роспатента № 2026837025. Отдельного квадратного значка нет намеренно: бренд
 * должен выглядеть одинаково на сайте, в CRM и в админке (см.
 * src/lib/brand.json).
 */
export default function BrandIcon() {
  return (
    <img
      src={BRAND_LOGO_URL}
      alt={BRAND_NAME}
      width={64}
      height={28}
      style={{ display: 'block', width: 64, height: 'auto' }}
    />
  )
}
