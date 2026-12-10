import type { Metadata } from 'next'
import { BRAND_NAME } from '@/lib/brand'

export const metadata: Metadata = {
  // Запасные метаданные для страниц вне языкового layout: бренд один раз —
  // в шаблоне, без повтора в default. Имя берём из src/lib/brand.json.
  title: {
    default: 'Агентство недвижимости',
    template: `%s | ${BRAND_NAME}`,
  },
  description: `Премиальное агентство недвижимости ${BRAND_NAME}. Квартиры, дома, коммерческая недвижимость. Северная Осетия.`,
  keywords: ['недвижимость', 'Владикавказ', 'Осетия', 'квартиры', 'дома', BRAND_NAME],
  icons: { icon: '/brand/icon.png' },
  openGraph: {
    type: 'website',
    locale: 'ru_RU',
    siteName: BRAND_NAME,
    title: `${BRAND_NAME} — Агентство недвижимости`,
    description: `Премиальное агентство недвижимости ${BRAND_NAME}. Квартиры, дома, коммерческая недвижимость.`,
  },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return children
}
