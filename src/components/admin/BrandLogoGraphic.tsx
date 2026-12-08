'use client'

import { BRAND_LOGO_URL, BRAND_NAME } from '@/lib/brand'

/**
 * Логотип на странице входа в админку Payload — тот же файл N15, что в шапке
 * сайта и CRM (см. src/lib/brand.json). Светлое золото #A98544 читается и на
 * тёмной, и на светлой теме админки, поэтому отдельный вариант не нужен.
 */
export default function BrandLogoGraphic() {
  return (
    <img
      src={BRAND_LOGO_URL}
      alt={BRAND_NAME}
      width={220}
      height={93}
      style={{ display: 'block', width: 220, height: 'auto' }}
    />
  )
}
