'use client'

import { BRAND_LOGO_URL, BRAND_NAME } from '@/lib/brand'

/**
 * Логотип на странице входа в админку Payload — тот же файл N15 из заявки
 * Роспатента № 2026837025, что в шапке сайта и CRM (см. src/lib/brand.json).
 * Отдельный вариант для тёмной темы не нужен: фирменное золото читается на
 * зелёном фоне админки.
 */
export default function BrandLogoGraphic() {
  return (
    <img
      src={BRAND_LOGO_URL}
      alt={BRAND_NAME}
      width={220}
      height={96}
      style={{ display: 'block', width: 220, height: 'auto' }}
    />
  )
}
