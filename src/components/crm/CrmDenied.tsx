'use client'

import type { Dict } from '@/i18n/dictionaries'
import { BrandLogo } from '@/components/ui/BrandLogo'

export const CrmDenied = ({ t }: { t: Dict }) => {
  const logout = async () => {
    await fetch('/api/users/logout', { method: 'POST', credentials: 'include' })
    window.location.href = '/'
  }

  return (
    <main className="crm-access-denied">
      <div>
        {/* Знак — тот же файл из заявки Роспатента, что в шапке и CRM:
            текстовое «N15» прежним шрифтом с засечками здесь не остаётся */}
        <BrandLogo className="crm-denied-logo" />
        <h1>{t.crm.deniedTitle}</h1>
        <p>{t.crm.deniedText}</p>
        <button type="button" className="crm-denied-back" onClick={() => void logout()} style={{ background: 'none', border: 0, cursor: 'pointer', color: 'inherit' }}>
          {t.crm.deniedLogout}
        </button>
      </div>
    </main>
  )
}
