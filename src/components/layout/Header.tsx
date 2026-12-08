'use client'

import { useEffect, useRef, useState, type FC } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useI18n } from '@/i18n/i18n-provider'
import { LangSwitcher } from '@/i18n/lang-switcher'
import { ThemeSwitcher } from '@/components/ui/ThemeSwitcher'
import { MusicPlayer } from '@/components/layout/MusicPlayer'
import CabinetBadge from '@/components/layout/CabinetBadge'
import MortgageCalculator from '@/components/layout/MortgageCalculator'
import { SiteSearch } from '@/components/layout/SiteSearch'
import { BrandLogo } from '@/components/ui/BrandLogo'
import { BRAND_NAME } from '@/lib/brand'
import { reachGoal } from '@/lib/metrika'
// Общий номер агентства — один на весь сайт: та же ссылка, что у кнопки
// «Позвонить» в карточке объекта, когда номер агента клиенту не показывается
import { SITE_PHONE_TEL } from '@/lib/call-routing'
// Видимость раздела «Посуточно» на публичном сайте: пока флаг выключен,
// пункт меню не показываем (данные и раздел в CRM остаются)
import { DAILY_RENT_PUBLIC_ENABLED } from '@/lib/object-deal-types'
// Временно скрытые направления («Дизайн интерьера», «Строительство частных
// домов», «Зарубежная недвижимость»): их пунктов нет в меню, данные остаются
import { isPublicDirectionHidden } from '@/lib/public-directions'

// Иконка телефона — контурная, цвет берёт из currentColor (золотой акцент),
// чтобы кнопка «Позвонить нам» выглядела в едином стиле с остальной шапкой.
const phoneIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
  </svg>
)

// Иконка калькулятора — контурная, цвет берёт из currentColor (золотой
// акцент), как у иконки телефона: кнопка «Ипотечный калькулятор» выглядит
// в едином стиле с остальной шапкой.
const calculatorIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="2" width="16" height="20" rx="2" />
    <path d="M8 6h8" />
    <path d="M8.5 11.5h.01" />
    <path d="M12 11.5h.01" />
    <path d="M15.5 11.5h.01" />
    <path d="M8.5 15h.01" />
    <path d="M12 15h.01" />
    <path d="M15.5 15h.01" />
    <path d="M8.5 18.5h.01" />
    <path d="M12 18.5h.01" />
  </svg>
)

// Иконка личного кабинета (силуэт человека) — контурная, цвет берёт из
// currentColor (золотой акцент), как у иконок телефона и калькулятора:
// в шапке кнопка «Личный кабинет» компактная, без подписи, поэтому
// значение имеет только значок. Подпись доступна как подсказка (title)
// и для скринридеров (aria-label).
const cabinetIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </svg>
)

// Иконка «Новости и статьи» (газета) — контурная, цвет берёт из currentColor
// (золотой акцент), как у телефона, калькулятора и кабинета. В шапке пункт
// «Блог» убран из текстового меню и обозначен этим значком: подпись остаётся
// в подсказке (title) и у скринридеров (aria-label).
const newsIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2" />
    <path d="M18 14h-8" />
    <path d="M15 18h-5" />
    <path d="M10 6h8v4h-8V6Z" />
  </svg>
)

export const Header: FC = () => {
  const [isOpen, setIsOpen] = useState(false)
  // Модальное окно ипотечного калькулятора (кнопка «Ипотечный калькулятор»
  // в шапке и пункт в мобильном меню). При загрузке страницы не открывается.
  const [calcOpen, setCalcOpen] = useState(false)
  // Раскрытие раздела «Недвижимость»: на компьютере — по наведению/клику,
  // на телефоне — по нажатию (аккордеон). Состояние общее для обоих
  // вариантов меню, но виден на экране только один из них.
  const [realtyOpen, setRealtyOpen] = useState(false)
  // Раскрытие раздела «Услуги» — те же правила, что у «Недвижимости»
  const [servicesOpen, setServicesOpen] = useState(false)
  // Направление «Услуг», чей второй уровень раскрыт; null — показывается
  // только первый уровень (направления). Общее для десктопа и мобильного
  const [servicesDir, setServicesDir] = useState<string | null>(null)
  // Выпадающее меню «Услуги» раскрывается от левого края кнопки; если
  // справа не хватает места — от правого края влево (см. ниже)
  const [servicesAlignRight, setServicesAlignRight] = useState(false)
  // Области выпадающих панелей — для закрытия по клику вне меню
  const servicesWrapRef = useRef<HTMLDivElement>(null)
  const realtyWrapRef = useRef<HTMLDivElement>(null)
  // Те же разделы в мобильном меню — отдельные узлы: аккордеон на телефоне
  // не вложен в десктопные обёртки, и без этого нажатие на подпункт
  // считалось кликом «вне меню» и закрывало список до перехода по ссылке
  const mobileServicesWrapRef = useRef<HTMLDivElement>(null)
  const mobileRealtyWrapRef = useRef<HTMLDivElement>(null)
  // Выпадающее меню «Услуги» — для оценки ширины при переключении
  // направлений (ширина панели после переключения ещё не отрисована)
  const servicesPanelRef = useRef<HTMLDivElement>(null)
  const { lang, t } = useI18n()
  // Текущий адрес — для подсветки активного пункта меню
  const pathname = usePathname()

  // Раздел «Недвижимость»: общий каталог + направления. Каждый пункт ведёт
  // на свою страницу: каталог с фильтром (Покупка/Аренда), направление
  // «Продажа» или отдельную страницу направления (Новостройки,
  // Межрегиональные объекты). «Зарубежная недвижимость» временно скрыта
  // (isPublicDirectionHidden) — пункт вернётся вместе с направлением.
  // Один список для десктопа и мобильного меню.
  const realtyLinks = [
    { href: `/${lang}/catalog`, label: t.nav.allObjects },
    { href: `/${lang}/catalog?type=sale`, label: t.nav.buy },
    { href: `/${lang}/sell`, label: t.nav.sell },
    { href: `/${lang}/catalog?type=rent`, label: t.nav.rent },
    { href: `/${lang}/newbuildings`, label: t.nav.newBuildings },
    // «Застройщики» — пункт внутри раздела «Новостройки»: компании, которые
    // строят новостройки (страница /[lang]/newbuildings/developers).
    // Отдельным пунктом верхнего меню не выносим — там уже 6 разделов (см.
    // §4 ux-ui-rules.md), поэтому живёт в выпадающем «Недвижимость»
    { href: `/${lang}/newbuildings/developers`, label: t.nav.developers },
    { href: `/${lang}/interregional`, label: t.nav.interregional },
    ...(isPublicDirectionHidden('foreign')
      ? []
      : [{ href: `/${lang}/foreign`, label: t.nav.foreign }]),
  ]

  // Раздел «Услуги»: двухуровневое меню. Первый уровень — три подраздела
  // по стороне сделки (Покупателям, Владельцам, Арендаторам) и направления
  // (Ипотека, Юридические услуги, Оценка недвижимости) — кнопки,
  // раскрывают второй уровень. «Дизайн интерьера» и «Строительство частных
  // домов» временно скрыты (isPublicDirectionHidden).
  // Второй уровень — услуги направления, каждый пункт ссылкой на страницу
  // услуги или на якорь её описания внутри страницы направления (id якорей
  // совпадают с id блоков на страницах: /services/legal#proverka-obekta
  // и т.д.). Покупка, продажа и аренда живут только в разделе
  // «Недвижимость». Названия пунктов, не совпадающие с заголовками
  // страниц и блоков, лежат в словаре (services.menu.*). Один список
  // для десктопа и мобильного меню.
  // стороне сделки: покупателям, владельцам, арендаторам — первыми:
  // это первый выбор клиента, дальше идут направления работ
  const serviceDirs = [
    {
      key: 'buyers',
      label: t.services.buyers.title,
      items: [
        { href: `/${lang}/services/buyers`, label: t.services.buyers.title },
        { href: `/${lang}/services/buyers#podbor`, label: t.services.buyers.items.selection.title },
        { href: `/${lang}/services/buyers#proverka`, label: t.services.buyers.items.check.title },
        { href: `/${lang}/services/buyers#ipoteka`, label: t.services.buyers.items.mortgage.title },
        { href: `/${lang}/services/buyers#priemka`, label: t.services.buyers.items.acceptance.title },
      ],
    },
    {
      key: 'owners',
      label: t.services.owners.title,
      items: [
        { href: `/${lang}/services/owners`, label: t.services.owners.title },
        { href: `/${lang}/services/owners/vygodnaya-prodazha`, label: t.services.owners.salePage.title },
        { href: `/${lang}/services/owners#ocenka`, label: t.services.owners.items.valuation.title },
        { href: `/${lang}/services/owners#prodvizhenie`, label: t.services.owners.items.marketing.title },
        { href: `/${lang}/services/owners#sdelka`, label: t.services.owners.items.deal.title },
      ],
    },
    {
      key: 'tenants',
      label: t.services.tenants.title,
      items: [
        { href: `/${lang}/services/tenants`, label: t.services.tenants.title },
        { href: `/${lang}/services/tenants#podbor`, label: t.services.tenants.items.selection.title },
        { href: `/${lang}/services/tenants#dogovor`, label: t.services.tenants.items.contract.title },
        { href: `/${lang}/services/tenants#peredacha`, label: t.services.tenants.items.handover.title },
        { href: `/${lang}/services/tenants#podderzhka`, label: t.services.tenants.items.support.title },
      ],
    },
    {
      key: 'ipoteka',
      label: t.services.menu.ipoteka,
      items: [
        // Страница покупки в кредит — первой: с неё начинается выбор
        // программы, дальше уже сопровождение и документы
        { href: `/${lang}/mortgage`, label: t.nav.mortgage },
        { href: `/${lang}/services/mortgage`, label: t.services.mortgage.title },
        { href: `/${lang}/services/broker`, label: t.services.broker.title },
        { href: `/${lang}/services/mortgage#raschet`, label: t.services.mortgage.raschet.title },
        { href: `/${lang}/services/mortgage#dokumenty`, label: t.services.menu.mortgage.dokumenty },
        { href: `/${lang}/services/mortgage#zayavka`, label: t.services.mortgage.zayavka.title },
      ],
    },
    {
      key: 'legal',
      label: t.services.legal.title,
      items: [
        { href: `/${lang}/services/legal#proverka-obekta`, label: t.services.legal.checkObject.title },
        { href: `/${lang}/services/legal#soprovozhdenie-sdelki`, label: t.services.legal.sdelka.title },
        { href: `/${lang}/services/legal#pereplanirovki`, label: t.services.legal.pereplanirovki.title },
        { href: `/${lang}/services/legal#privatizaciya`, label: t.services.legal.privatizaciya.title },
        { href: `/${lang}/services/legal#nasledstvo`, label: t.services.legal.nasledstvo.title },
        { href: `/${lang}/services/legal#proverka-riskov`, label: t.services.legal.risks.title },
      ],
    },
    {
      key: 'design',
      label: t.services.design.title,
      items: [
        { href: `/${lang}/services/design#dizayn-proekt`, label: t.services.design.proekt.title },
        { href: `/${lang}/services/design#planirovka`, label: t.services.design.planirovka.title },
        { href: `/${lang}/services/design#vizualizaciya`, label: t.services.design.vizualizaciya.title },
        { href: `/${lang}/services/design#podbor`, label: t.services.menu.design.podbor },
        { href: `/${lang}/services/design#komplektaciya`, label: t.services.design.komplektaciya.title },
        { href: `/${lang}/services/design#nadzor`, label: t.services.design.nadzor.title },
      ],
    },
    {
      key: 'build',
      label: t.services.build.title,
      items: [
        { href: `/${lang}/services/build#proektirovanie`, label: t.services.menu.build.proektirovanie },
        { href: `/${lang}/services/build#podryadchiki`, label: t.services.build.podryadchiki.title },
        { href: `/${lang}/services/build#smeta`, label: t.services.build.smeta.title },
        { href: `/${lang}/services/build#pod-klyuch`, label: t.services.build.podKlyuch.title },
        { href: `/${lang}/services/build#kommunikacii`, label: t.services.build.kommunikacii.title },
        { href: `/${lang}/services/build#otdelka`, label: t.services.build.otdelka.title },
      ],
    },
    {
      key: 'valuation',
      label: t.services.valuation.title,
      items: [
        { href: `/${lang}/services/valuation#kvartira`, label: t.services.menu.valuation.kvartira },
        { href: `/${lang}/services/valuation#dom`, label: t.services.menu.valuation.dom },
        { href: `/${lang}/services/valuation#uchastok`, label: t.services.menu.valuation.uchastok },
        { href: `/${lang}/services/valuation#kommercheskiy`, label: t.services.menu.valuation.kommercheskiy },
      ],
    },
  ].filter((dir) => !isPublicDirectionHidden(dir.key))
  // Направление, чей второй уровень раскрыт сейчас
  const activeDir = serviceDirs.find((dir) => dir.key === servicesDir)

  // Плоские пункты верхнего меню: в разметке стоят между «Недвижимостью»
  // и «Услугами» — Доска объявлений → Посуточно → Партнёры. «Как работает
  // площадка» перенесена в подвал, «Блог» обозначен значком газеты в правом
  // блоке, «Контакты» — значком телефона там же (в текстовом меню их нет).
  // «Посуточно» временно скрыт (DAILY_RENT_PUBLIC_ENABLED): данные остаются
  // в CRM, пункт вернётся вместе с разделом
  const navLinks = [
    { href: `/${lang}/board`, label: t.nav.board },
    ...(DAILY_RENT_PUBLIC_ENABLED
      ? [{ href: `/${lang}/daily`, label: t.nav.daily }]
      : []),
    { href: `/${lang}/partners`, label: t.nav.partners },
  ]

  // Страница покупки в кредит — «Ипотека и выгодные условия». Отдельным
  // пунктом она стоит только в мобильном меню: это вертикальный список,
  // место в нём есть, и до страницы один тап. В десктопной шапке новый пункт
  // распирал бы меню (в нём уже нет запаса ширины — см. историю кнопки
  // «Ипотечный калькулятор»), поэтому там он подпунктом первого уровня
  // в «Услуги» → «Ипотека» (см. serviceDirs выше)
  const creditLinks = [{ href: `/${lang}/mortgage`, label: t.nav.mortgage }]

  // Активный пункт меню — раздел текущей страницы. В адресах пунктов могут
  // быть параметры (?type=sale) — сравниваем только путь. Активный пункт
  // подсвечен кремовым текстом и тонкой золотой линией: на зелёной шапке
  // заливка и зелёный акцент не читаются, поэтому акцент здесь золотой.
  const isActivePath = (href: string) => {
    const path = href.split('?')[0]
    return pathname === path || pathname.startsWith(`${path}/`)
  }
  const navItemClass = (active: boolean) =>
    `relative text-sm tracking-wider uppercase transition-colors duration-300 ${
      active
        ? 'text-[var(--n15-white)] after:absolute after:left-0 after:right-0 after:-bottom-1 after:h-px after:bg-[var(--n15-green-gold)]'
        : 'text-[var(--n15-silver)] hover:text-[var(--n15-gold)]'
    }`
  // Иконочные ссылки правого блока (Новости и статьи, Контакты): активный
  // раздел подсвечен золотой заливкой, как активный пункт текстового меню —
  // но без подчёркивающей линии (она рассчитана на текст)
  const iconLinkClass = (active: boolean) =>
    `inline-flex items-center px-2.5 py-2.5 border transition-all duration-300 ${
      active
        ? 'border-[var(--n15-gold)]/60 bg-[var(--n15-gold)]/15 text-[var(--n15-gold)]'
        : 'border-[var(--n15-gold)]/30 text-[var(--n15-gold)] hover:bg-[var(--n15-gold)]/8'
    }`
  // «Недвижимость» активна на страницах каталога, продажи и направлений,
  // «Услуги» — на страницах услуг: подсвечиваем и раскрытый раздел.
  const realtyActive = realtyLinks.some((link) => isActivePath(link.href))
  const servicesActive = isActivePath(`/${lang}/services`)

  // Панели «Недвижимость» и «Услуги» не должны быть открыты одновременно.
  // При открытии «Услуг» показываем только первый уровень: выбранное ранее
  // направление сбрасываем — подпункты не раскрываются «сразу».
  const openServices = () => {
    setServicesOpen(true)
    setRealtyOpen(false)
    setServicesDir(null)
    setServicesAlignRight(false)
  }
  const openRealty = () => {
    setRealtyOpen(true)
    setServicesOpen(false)
  }
  const closePanels = () => {
    setServicesOpen(false)
    setRealtyOpen(false)
    setServicesDir(null)
  }
  // Клик по кнопке «Услуги» / «Недвижимость»: открытие закрывает соседнюю
  // панель, закрытие сбрасывает и раскрытое направление
  const toggleServices = () => {
    if (servicesOpen) {
      closePanels()
    } else {
      openServices()
    }
  }
  const toggleRealty = () => {
    if (realtyOpen) {
      setRealtyOpen(false)
    } else {
      openRealty()
    }
  }
  // Клик по направлению «Услуг» раскрывает его второй уровень, повторный
  // клик по раскрытому направлению закрывает второй уровень
  const toggleDir = (key: string) => {
    const closing = servicesDir === key
    setServicesDir(closing ? null : key)
    fitServicesMenuToScreen(closing)
  }

  // Меню «Услуги» раскрывается от левого края кнопки; когда раскрыт
  // второй уровень (две колонки рядом), на узких экранах ему может не
  // хватить места справа — тогда раскрываем от правого края кнопки
  // влево, чтобы меню не выходило за границу экрана. Вызывается из
  // обработчиков, когда DOM ещё со старой шириной панели, поэтому
  // ширину после переключения оцениваем по текущей (ширины колонок
  // заданы классами w-72; вторая колонка 288px + разделитель 1px).
  const fitServicesMenuToScreen = (closing: boolean) => {
    const wrapper = servicesWrapRef.current
    const panel = servicesPanelRef.current
    // На телефоне панель не видна (скрыта вместе с десктопной
    // навигацией) — выравнивание не требуется
    if (!wrapper || !panel || panel.offsetWidth === 0) return
    const dirExtraWidth = 289
    const width = closing
      ? panel.offsetWidth - dirExtraWidth
      : panel.offsetWidth + (servicesDir === null ? dirExtraWidth : 0)
    const rect = wrapper.getBoundingClientRect()
    const gap = 8 // небольшой отступ меню от края экрана
    const fitsRight = rect.left + width <= window.innerWidth - gap
    // Влево раскрываем только тогда, когда справа места нет, а слева есть
    setServicesAlignRight(!fitsRight && rect.right - width >= gap)
  }

  // Клик вне выпадающих меню (по странице) закрывает их: слушаем нажатия
  // на документе, пока открыта хотя бы одна из панелей
  useEffect(() => {
    if (!servicesOpen && !realtyOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      // Учитываем и десктопные панели, и мобильные аккордеоны: на телефоне
      // подпункты живут вне десктопных обёрток
      const inServices =
        (servicesWrapRef.current?.contains(target) ?? false) ||
        (mobileServicesWrapRef.current?.contains(target) ?? false)
      const inRealty =
        (realtyWrapRef.current?.contains(target) ?? false) ||
        (mobileRealtyWrapRef.current?.contains(target) ?? false)
      if (!inServices && !inRealty) {
        setServicesOpen(false)
        setRealtyOpen(false)
        setServicesDir(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [servicesOpen, realtyOpen])

  return (
    // n15-header — глубокий зелёный шапки (см. globals.css): внутри неё
    // кремовый текст и светлое золото вместо тёмного фирменного золота
    <header className="n15-header fixed top-0 left-0 right-0 z-50 bg-[var(--n15-black)]/80 backdrop-blur-md border-b border-[var(--n15-gold)]/10">
      <div className="n15-container flex items-center justify-between h-20">
        {/* Логотип N15 — единый файл из src/lib/brand.json (см. BrandLogo) */}
        <Link href={`/${lang}`} className="flex items-center group" aria-label={`${BRAND_NAME} — на главную`}>
          <BrandLogo className="h-9 w-auto transition-transform duration-500 group-hover:scale-105" />
        </Link>

        {/* Desktop nav: только пункты меню — кнопки, переключатели языка и
            темы, музыка вынесены в отдельный блок у правого края (см. ниже).

            Отступ слева фиксированный (42px, с xl — 56px): логотип больше не
            «липнет» к первому пункту, но и на широких экранах зазор не растёт
            сам по себе — меню читается как продолжение логотипа. Свободное
            место целиком забирает ml-auto правого блока (auto-отступы
            разбирают его раньше, чем justify-between контейнера), поэтому
            шапка остаётся спокойной, а не забитой от края до края */}
        <nav className="hidden lg:flex items-center gap-6 xl:gap-7 ml-12 xl:ml-16">
          {/* «Недвижимость»: выпадающий список подразделов по наведению и клику */}
          <div
            className="relative"
            ref={realtyWrapRef}
            onMouseEnter={openRealty}
            onMouseLeave={() => closePanels()}
          >
            <button
              type="button"
              onClick={() => toggleRealty()}
              aria-expanded={realtyOpen}
              aria-haspopup="true"
              className={`flex items-center gap-2 cursor-pointer ${navItemClass(realtyOpen || realtyActive)}`}
              style={{ background: 'none', border: 0, cursor: 'pointer' }}
            >
              {t.nav.realty}
              <span
                className={`text-[9px] text-[var(--n15-gold)] transition-transform duration-300 ${realtyOpen ? 'rotate-180' : ''}`}
              >
                ▼
              </span>
            </button>
            {realtyOpen && (
              <div className="absolute top-full left-0 pt-2">
                <div className="n15-menu-panel min-w-56 py-2 bg-[var(--n15-black)] border border-[var(--n15-gold)]/15 shadow-xl">
                  {realtyLinks.map((link) => (
                    <Link
                      key={link.href}
                      href={link.href}
                      onClick={() => setRealtyOpen(false)}
                      className="block px-5 py-2.5 text-sm tracking-wider uppercase text-[var(--n15-silver)] hover:text-[var(--n15-gold)] hover:bg-[var(--n15-gold)]/8 transition-colors"
                    >
                      {link.label}
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Плоские пункты верхнего меню: Доска объявлений → Партнёры
              (пока раздел «Посуточно» скрыт). Стоят между «Недвижимостью»
              и «Услугами» (см. navLinks) */}
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={navItemClass(isActivePath(link.href))}
            >
              {link.label}
            </Link>
          ))}

          {/* «Услуги»: двухуровневое меню. Открывается по наведению и по
              клику, но показывается только первый уровень — пять
              направлений; подпункты при открытии не видны и по наведению
              не раскрываются. Второй уровень (услуги направления)
              открывается кликом по направлению — справа от списка */}
          <div
            className="relative"
            ref={servicesWrapRef}
            onMouseEnter={openServices}
            onMouseLeave={() => closePanels()}
          >
            <button
              type="button"
              onClick={() => toggleServices()}
              aria-expanded={servicesOpen}
              aria-haspopup="true"
              className={`flex items-center gap-2 cursor-pointer ${navItemClass(servicesOpen || servicesActive)}`}
              style={{ background: 'none', border: 0, cursor: 'pointer' }}
            >
              {t.nav.services}
              <span
                className={`text-[9px] text-[var(--n15-gold)] transition-transform duration-300 ${servicesOpen ? 'rotate-180' : ''}`}
              >
                ▼
              </span>
            </button>
            {servicesOpen && (
              <div
                ref={servicesPanelRef}
                className={`absolute top-full pt-2 ${servicesAlignRight ? 'right-0' : 'left-0'}`}
              >
                <div className="n15-menu-panel flex flex-col bg-[var(--n15-black)] border border-[var(--n15-gold)]/15 shadow-xl">
                  <div className="flex">
                    {/* Первый уровень: направления — кнопки */}
                    <div className="flex flex-col py-2 w-72">
                      {serviceDirs.map((dir) => {
                        const isActive = servicesDir === dir.key
                        return (
                          <button
                            key={dir.key}
                            type="button"
                            onClick={() => toggleDir(dir.key)}
                            aria-expanded={isActive}
                            className={`flex items-center justify-between gap-3 px-5 py-2.5 w-full text-sm tracking-wider uppercase text-left transition-colors cursor-pointer ${
                              isActive
                                ? 'bg-[var(--n15-gold)]/8 text-[var(--n15-gold)]'
                                : 'text-[var(--n15-silver)] hover:bg-[var(--n15-gold)]/8 hover:text-[var(--n15-gold)]'
                            }`}
                            style={{ border: 0, cursor: 'pointer' }}
                          >
                            {dir.label}
                            <span
                              className={`text-[10px] leading-none transition-colors ${isActive ? 'text-[var(--n15-gold)]' : 'text-[var(--n15-gold)]/40'}`}
                              aria-hidden="true"
                            >
                              ›
                            </span>
                          </button>
                        )
                      })}
                    </div>
                    {/* Второй уровень: услуги выбранного направления —
                        ссылки на страницы услуг и якоря описаний */}
                    {activeDir && (
                      <div className="flex flex-col py-2 w-72 border-l border-[var(--n15-gold)]/15">
                        {activeDir.items.map((item) => (
                          <Link
                            key={item.href}
                            href={item.href}
                            onClick={() => closePanels()}
                            className="block px-5 py-2.5 text-sm tracking-wider uppercase text-[var(--n15-silver)] hover:bg-[var(--n15-gold)]/8 hover:text-[var(--n15-gold)] transition-colors"
                          >
                            {item.label}
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                  {/* Полный перечень услуг — отдельной страницей */}
                  <Link
                    href={`/${lang}/services`}
                    onClick={() => closePanels()}
                    className="block px-5 pt-3 pb-2 border-t border-[var(--n15-gold)]/10 text-sm tracking-wider uppercase text-[var(--n15-silver)] hover:text-[var(--n15-gold)] transition-colors"
                  >
                    {t.services.viewAll} →
                  </Link>
                </div>
              </div>
            )}
          </div>

        </nav>

        {/* Правый блок: поиск, «Новости и статьи», «Контакты», калькулятор,
            кабинет и переключатели языка, темы, музыки — одна группа с единым
            зазором 10.5px (gap-3), без вложенных подгрупп: кнопки стоят в
            одном ритме с переключателями. ml-auto прижимает блок к правому
            краю и забирает всё свободное место шапки (auto-отступы разбирают
            его раньше justify-between), поэтому меню остаётся у логотипа.

            «Новости и статьи» и «Контакты» — компактные иконочные ссылки
            (газета и телефон): в текстовом меню этих пунктов больше нет.
            Подписи — в title и aria-label, как у остальных иконочных кнопок */}
        <div className="hidden lg:flex items-center gap-3 ml-auto">
          {/* Поиск по сайту — компактная иконка, как калькулятор и кабинет:
              раскрывает панель со строкой и найдёнными материалами
              (объекты, ЖК, застройщики, услуги, статьи) */}
          <SiteSearch />

          {/* «Новости и статьи» — значок газеты со ссылкой на блог. Заменяет
              текстовый пункт «Блог» в верхнем меню */}
          <Link
            href={`/${lang}/blog`}
            aria-label={t.nav.news}
            title={t.nav.news}
            className={iconLinkClass(isActivePath(`/${lang}/blog`))}
          >
            {newsIcon}
          </Link>

          {/* «Контакты» — простой значок телефона перед калькулятором:
              открывает страницу контактов. Отдельной tel:-кнопки в шапке
              больше нет — звонок в один тап остался в мобильном меню, а на
              компьютере телефон — первым на странице контактов */}
          <Link
            href={`/${lang}/contacts`}
            aria-label={t.nav.contacts}
            title={t.nav.contacts}
            className={iconLinkClass(isActivePath(`/${lang}/contacts`))}
          >
            {phoneIcon}
          </Link>

          {/* «Ипотечный калькулятор» — компактная иконка, как «Личный
              кабинет»: подпись занимала 238px (больше четырёх пунктов меню
              вместе) и распирала шапку, из-за чего меню прижималось к
              логотипу вплотную. Иконка узнаваема, а полный текст остаётся
              в подсказке (title), у скринридеров (aria-label) и в мобильном
              меню */}
          <button
            type="button"
            onClick={() => setCalcOpen(true)}
            aria-label={t.nav.calc}
            title={t.nav.calc}
            className="inline-flex items-center px-2.5 py-2.5 border border-[var(--n15-gold)]/30 text-[var(--n15-gold)] hover:bg-[var(--n15-gold)]/8 transition-all duration-300"
          >
            {calculatorIcon}
          </button>

          {/* «Личный кабинет» — компактная иконка (как и калькулятор):
              подписи в шапке нет, поэтому кнопка не теснит меню. Переход
              тот же — /{lang}/lk; назначение кнопки остаётся и текстом
              подсказки (title), и для скринридеров (aria-label). Родитель
              relative: бейдж непрочитанных сообщений выносится в угол
              кнопки */}
          <Link
            href={`/${lang}/lk`}
            aria-label={t.nav.cabinet}
            title={t.nav.cabinet}
            className="relative inline-flex items-center px-2.5 py-2.5 border border-[var(--n15-gold)]/30 text-[var(--n15-gold)] hover:bg-[var(--n15-gold)]/8 transition-all duration-300"
          >
            {cabinetIcon}
            <CabinetBadge />
          </Link>
          <LangSwitcher />
          <ThemeSwitcher />
          {/* Фоновая музыка: трек зависит от языка сайта, автозапуска нет.
              Ползунок громкости и подпись о лицензии — при наведении на кнопку */}
          <MusicPlayer />
        </div>

        {/* Mobile hamburger: точный inline-стиль, чтобы крест всегда был ровно по центру кнопки */}
        <button
          className="lg:hidden relative flex items-center justify-center w-10 h-10 shrink-0"
          onClick={() => setIsOpen(!isOpen)}
          aria-label={t.nav.menu}
          style={{ background: 'none', border: 0, cursor: 'pointer' }}
        >
          <span
            className="block bg-[var(--n15-gold)]"
            style={{
              position: 'absolute', width: 24, height: 1, left: 8, top: 19.5,
              transformOrigin: '12px 0.5px',
              transform: isOpen ? 'rotate(45deg)' : 'translateY(-4px)',
              transition: 'transform .3s ease',
            }}
          />
          <span
            className="block bg-[var(--n15-gold)]"
            style={{
              position: 'absolute', width: 24, height: 1, left: 8, top: 19.5,
              opacity: isOpen ? 0 : 1,
              transition: 'opacity .2s ease',
            }}
          />
          <span
            className="block bg-[var(--n15-gold)]"
            style={{
              position: 'absolute', width: 24, height: 1, left: 8, top: 19.5,
              transformOrigin: '12px 0.5px',
              transform: isOpen ? 'rotate(-45deg)' : 'translateY(4px)',
              transition: 'transform .3s ease',
            }}
          />
        </button>
      </div>

      {/* Mobile menu */}
      {isOpen && (
        <div className="lg:hidden bg-[var(--n15-charcoal)] border-b border-[var(--n15-gold)]/10">
          <nav className="n15-container flex flex-col py-6 gap-4">
            {/* Поиск по сайту — первым в мобильном меню: до него один тап,
                панель раскрывается на месте, переход закрывает меню */}
            <SiteSearch variant="mobile" onNavigate={() => setIsOpen(false)} />
            {/* «Недвижимость»: подразделы раскрываются по нажатию */}
            <div className="flex flex-col" ref={mobileRealtyWrapRef}>
              <button
                type="button"
                onClick={() => toggleRealty()}
                aria-expanded={realtyOpen}
                className={`flex items-center justify-between w-full py-2 cursor-pointer ${navItemClass(realtyOpen || realtyActive)}`}
                style={{ background: 'none', border: 0, cursor: 'pointer' }}
              >
                {t.nav.realty}
                <span
                  className={`text-[9px] text-[var(--n15-gold)] transition-transform duration-300 ${realtyOpen ? 'rotate-180' : ''}`}
                >
                  ▼
                </span>
              </button>
              {realtyOpen && (
                <div className="flex flex-col gap-1 pl-4 mt-1 border-l border-[var(--n15-gold)]/15">
                  {realtyLinks.map((link) => (
                    <Link
                      key={link.href}
                      href={link.href}
                      className="text-sm tracking-wider uppercase text-[var(--n15-silver)] hover:text-[var(--n15-gold)] transition-colors py-2"
                      onClick={() => {
                        closePanels()
                        setIsOpen(false)
                      }}
                    >
                      {link.label}
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* Плоские пункты: Доска объявлений → Партнёры (пока раздел
                «Посуточно» скрыт; см. navLinks) — до «Услуг», как в шапке
                на компьютере */}
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className={`py-2 ${navItemClass(isActivePath(link.href))}`}
                onClick={() => setIsOpen(false)}
              >
                {link.label}
              </Link>
            ))}

            {/* «Услуги»: первый уровень — направления по нажатию; при
                открытии подпункты не показываются. Второй уровень (услуги
                направления) раскрывается нажатием по направлению —
                отдельным блоком под ним */}
            <div className="flex flex-col" ref={mobileServicesWrapRef}>
              <button
                type="button"
                onClick={() => toggleServices()}
                aria-expanded={servicesOpen}
                className={`flex items-center justify-between w-full py-2 cursor-pointer ${navItemClass(servicesOpen || servicesActive)}`}
                style={{ background: 'none', border: 0, cursor: 'pointer' }}
              >
                {t.nav.services}
                <span
                  className={`text-[9px] text-[var(--n15-gold)] transition-transform duration-300 ${servicesOpen ? 'rotate-180' : ''}`}
                >
                  ▼
                </span>
              </button>
              {servicesOpen && (
                <div className="flex flex-col gap-1 pl-4 mt-1 border-l border-[var(--n15-gold)]/15">
                  {serviceDirs.map((dir) => {
                    const isActive = servicesDir === dir.key
                    return (
                      <div key={dir.key} className="flex flex-col">
                        <button
                          type="button"
                          onClick={() => toggleDir(dir.key)}
                          aria-expanded={isActive}
                          className={`flex items-center justify-between w-full text-sm tracking-wider uppercase py-2 cursor-pointer transition-colors ${
                            isActive
                              ? 'text-[var(--n15-gold)]'
                              : 'text-[var(--n15-silver)] hover:text-[var(--n15-gold)]'
                          }`}
                          style={{ background: 'none', border: 0, cursor: 'pointer' }}
                        >
                          {dir.label}
                          <span
                            className={`text-[9px] text-[var(--n15-gold)] transition-transform duration-300 ${isActive ? 'rotate-180' : ''}`}
                          >
                            ▼
                          </span>
                        </button>
                        {isActive && (
                          <div className="flex flex-col pl-4 border-l border-[var(--n15-gold)]/15">
                            {dir.items.map((item) => (
                              <Link
                                key={item.href}
                                href={item.href}
                                className="text-sm tracking-wider uppercase text-[var(--n15-silver)] hover:text-[var(--n15-gold)] transition-colors py-2"
                                onClick={() => {
                                  closePanels()
                                  setIsOpen(false)
                                }}
                              >
                                {item.label}
                              </Link>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                  <Link
                    href={`/${lang}/services`}
                    className="py-2 mt-2 text-sm tracking-wider uppercase text-[var(--n15-silver)] hover:text-[var(--n15-gold)] transition-colors"
                    onClick={() => {
                      closePanels()
                      setIsOpen(false)
                    }}
                  >
                    {t.services.viewAll} →
                  </Link>
                </div>
              )}
            </div>

            {/* Ипотека — сразу после «Услуг», до остальных разделов:
                это страница, с которой приходит заявка */}
            {creditLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className={`py-2 ${navItemClass(isActivePath(link.href))}`}
                onClick={() => setIsOpen(false)}
              >
                {link.label}
              </Link>
            ))}

            {/* «Новости и статьи» и «Контакты»: в шапке на компьютере это
                значки газеты и телефона, здесь — обычные пункты списка:
                на телефоне текстовые строки удобнее иконок (§11) */}
            <Link
              href={`/${lang}/blog`}
              className={`py-2 ${navItemClass(isActivePath(`/${lang}/blog`))}`}
              onClick={() => setIsOpen(false)}
            >
              {t.nav.news}
            </Link>
            <Link
              href={`/${lang}/contacts`}
              className={`py-2 ${navItemClass(isActivePath(`/${lang}/contacts`))}`}
              onClick={() => setIsOpen(false)}
            >
              {t.nav.contacts}
            </Link>
            {/* Звонок — в мобильном меню (не сжимает строку навигации).
                tel:-ссылка на общий номер; текст номера не показывается */}
            <a
              href={SITE_PHONE_TEL}
              className="n15-cta-green flex items-center justify-center gap-2 px-5 py-3 text-sm tracking-wider uppercase border border-[var(--n15-gold)]/40 transition-colors"
              onClick={() => {
                reachGoal('call_click')
                setIsOpen(false)
              }}
            >
              {phoneIcon}
              {t.nav.callUs}
            </a>
            {/* «Ипотечный калькулятор»: открывает модальное окно калькулятора
                (меню при этом закрывается, чтобы окно заняло весь экран) */}
            <button
              type="button"
              onClick={() => {
                setCalcOpen(true)
                setIsOpen(false)
              }}
              className="mt-2 flex items-center justify-center gap-2 px-5 py-3 text-sm tracking-wider uppercase border border-[var(--n15-gold)]/30 text-[var(--n15-gold)] hover:bg-[var(--n15-gold)]/8 transition-colors"
            >
              {calculatorIcon}
              {t.nav.calc}
            </button>
            {/* «Личный кабинет» на телефоне — крупная кнопка во всю ширину
                (как «Позвонить нам» и «Ипотечный калькулятор»): подпись
                остаётся, по ней удобно попадать пальцем */}
            <Link
              href={`/${lang}/lk`}
              aria-label={t.nav.cabinet}
              className="mt-2 flex items-center justify-center gap-2 px-5 py-3 text-sm tracking-wider uppercase border border-[var(--n15-gold)]/30 text-[var(--n15-gold)] hover:bg-[var(--n15-gold)]/8 transition-colors"
              onClick={() => setIsOpen(false)}
            >
              {cabinetIcon}
              {t.nav.cabinet}
            </Link>
            {/* Фоновая музыка на телефоне: звук по умолчанию выключен (как
                и везде — автозапуска нет), поэтому это именно кнопка
                «включить», а не выключенный плеер */}
            <MusicPlayer variant="mobile" />
            <div className="flex justify-center items-center gap-3 pt-1">
              <LangSwitcher onNavigate={() => setIsOpen(false)} />
              <ThemeSwitcher />
            </div>
          </nav>
        </div>
      )}
      {/* Модальное окно ипотечного калькулятора — живёт в шапке, чтобы
          кнопка работала на всех страницах сайта. Контент окна рендерится
          порталом к <body>, поэтому backdrop-blur шапки (создаёт containing
          block для fixed) на него не влияет */}
      <MortgageCalculator open={calcOpen} onClose={() => setCalcOpen(false)} />
    </header>
  )
}
