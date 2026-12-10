import type { Dict } from '@/i18n/dictionaries'
import { areaHuman, type AreaUnit } from '@/lib/area-format'
import { floorHuman } from '@/lib/floor-format'
// Значки вариантов покупки на обложке — «Ипотека», «Семейная ипотека»,
// «Рассрочка», «Военная ипотека» (см. src/lib/purchase-options.ts)
import { purchaseBadges, purchaseOptionsApply } from '@/lib/purchase-options'
// Домовые категории — дом, таунхаус, коттедж, дача, часть дома
// (см. src/lib/object-categories.ts)
import { isHouseCategoryCode } from '@/lib/object-categories'
// Публичный адрес объекта: улица без номера дома, район, город или населённый
// пункт (см. src/lib/object-public-address.ts)
import { publicAddressParts, type PublicAddress } from '@/lib/object-public-address'

export interface ObjectListItem {
  id: number
  slug?: string
  title: string
  // Типы сделки: продажа, долгосрочная аренда и посуточная аренда
  // (см. src/lib/object-deal-types.ts)
  type: 'sale' | 'rent' | 'daily'
  category: string
  price: number
  area?: number
  /** Единица, в которой агент вводил площадь участка (are — «6 соток»,
   *  ha — «1,2 га»; у участка площадь объекта и есть площадь участка) */
  areaUnit?: AreaUnit
  /** Земельный участок частного дома, м² — в своей единице (plotAreaUnit) */
  plotArea?: number
  plotAreaUnit?: AreaUnit
  rooms?: number
  floor?: number
  totalFloors?: number
  /** Подтверждённые варианты покупки — коды из src/lib/purchase-options.ts.
   *  На обложке показываются значками (до двух, см. purchaseBadges) */
  purchaseOptions?: string[]
  /** Адрес без номера дома, корпуса и квартиры — их на сайте не показываем
   *  (см. src/lib/object-public-address.ts) */
  address?: PublicAddress
  /** Координаты точки объекта (ставятся картой в форме CRM). Нужны режиму
   *  «На карте» каталога: без координат объект на карту не попадает */
  coordinates?: { lat?: number; lng?: number }
  primaryImage?: {
    url?: string
    alt?: string
    focalPoint?: { x?: number; y?: number }
    // Payload-размеры: карточки грузят маленькую версию, а не оригинал (МБ)
    sizes?: { thumbnail?: { url?: string }; card?: { url?: string } }
  }
  agent?: {
    name?: string
    photo?: { url?: string; focalPoint?: { x?: number; y?: number }; sizes?: { thumbnail?: { url?: string } } }
  }
  /** Владелец карточки: 'office' — объект офиса N15 (личного агента нет),
   *  на карточке показывается агентство (см. src/lib/object-ownership.ts) */
  ownership?: string
}

// Фокальная точка из админки (кроп при загрузке) — object-position для object-cover,
// чтобы лицо/важная часть не обрезалась при любом соотношении сторон.
export function focalPosition(f?: { x?: number; y?: number }): React.CSSProperties | undefined {
  if (!f || f.x === undefined || f.y === undefined) return undefined
  return { objectPosition: `${f.x * 100}% ${f.y * 100}%` }
}

interface ObjectCardProps {
  obj: ObjectListItem
  lang: string
  t: Dict
}

export default function ObjectCard({ obj, lang, t }: ObjectCardProps) {
  // Участок, сохранённый в сотках или гектарах, показываем «6 соток» / «1,2 га»
  // (как ввёл агент); м² и остальные категории — «36,7 м²» с запятой
  const areaFmt = (n: number) => n.toLocaleString(t.locale, { maximumFractionDigits: 3 })
  const areaWords = { are: t.catalog.areaUnits, ha: t.catalog.hectareUnits }
  const areaLabel = areaHuman(obj.area, obj.areaUnit, areaWords, areaFmt)
  // Домовые категории: площадь дома и площадь участка — разные строки меты.
  // У земли площадь участка уже показана как площадь объекта, второй раз её
  // не выводим: иначе в мете стояли бы две одинаковые площади.
  const isHouse = isHouseCategoryCode(obj.category)
  const isLand = obj.category === 'land'
  const plotAreaLabel = areaHuman(obj.plotArea, obj.plotAreaUnit, areaWords, areaFmt)
  const plotAreaMeta = plotAreaLabel && !isLand ? `${t.object.plotArea}: ${plotAreaLabel}` : ''
  // Домовые категории — этажность дома («2 этажа»); у остальных —
  // как раньше: «этаж / всего этажей» (этаж квартиры в доме)
  const floorsLabel = isHouse
    ? floorHuman(obj.totalFloors, t.object.floorUnits, (n) => n.toLocaleString(t.locale))
    : (obj.floor || obj.totalFloors) && `${obj.floor || '?'}/${obj.totalFloors || '?'} ${t.object.floor.toLowerCase()}`
  // Тип объекта (квартира, дом, участок…) — первой строкой меты: по обложке
  // видно, что за объект, не открывая карточку. Если заголовок карточки уже
  // совпадает с типом («Дом»), не повторяем его второй раз.
  const categoryLabel = t.categoryLabels[obj.category as keyof typeof t.categoryLabels] || obj.category
  const titleKey = obj.title.trim().toLocaleLowerCase(t.locale)
  const categoryKey = categoryLabel.trim().toLocaleLowerCase(t.locale)
  const meta = [
    categoryKey !== titleKey ? categoryLabel : '',
    areaLabel,
    plotAreaMeta,
    obj.rooms && `${obj.rooms} ${t.catalog.rooms}`,
    floorsLabel,
  ].filter(Boolean).join(' • ')

  // Значки вариантов покупки — рядом с бейджем «Продажа»/«Аренда», не больше
  // двух: при трёх и более вариантах обложка не перегружается, полный список
  // остаётся в карточке объекта (см. purchaseBadges). У аренды и земельных
  // участков вариантов покупки не бывает — значки им не показываем, даже если
  // отметки остались в старых данных (у продажи жилья и коммерции — показываем)
  const badges = (purchaseOptionsApply(obj.type, obj.category) ? purchaseBadges(obj.purchaseOptions) : [])
    .map((key) => t.object.purchaseBadges[key])

  const agentInitials = obj.agent?.name
    ? obj.agent.name.split(' ').map((n) => n[0]).join('').slice(0, 2)
    : ''

  // Объект офиса N15: принадлежит агентству — вместо имени сотрудника
  // показываем агентство, даже если на карточке остался прежний ответственный
  // (владелец важнее связи; см. src/lib/object-ownership.ts). Фото в блоке нет:
  // подставлять чужое лицо нельзя, поэтому монограмма «N15».
  const isOfficeObject = obj.ownership === 'office'

  // Публичный адрес карточки — человекочитаемый slug
  // («kvartira-vesennyaya-40m2-a1b2c3», см. src/lib/object-slug.ts). Номер
  // объекта в ссылку не попадает: по /catalog/199 объекты перебирались
  // подряд. Slug латинский намеренно — кириллические сегменты адреса эта
  // сборка Next.js роутером не матчит (404). Без slug (карточка ещё не
  // проиндексирована задачей переноса адресов) ведём в каталог, а не по
  // внутреннему номеру.
  const href = obj.slug ? `/${lang}/catalog/${obj.slug}` : `/${lang}/catalog`

  // Карточка грузит Payload-размер card/thumbnail, а не оригинал (экономия МБ)
  const primarySrc = obj.primaryImage?.sizes?.card?.url || obj.primaryImage?.sizes?.thumbnail?.url || obj.primaryImage?.url

  return (
    <a href={href} className="object-card group block flex h-full flex-col bg-[var(--search-bg)]">
      <div className="object-card__media bg-[var(--n15-charcoal)]">
        {primarySrc && obj.primaryImage ? (
          <img
            src={primarySrc}
            alt={obj.primaryImage.alt || obj.title}
            loading="lazy"
            style={focalPosition(obj.primaryImage.focalPoint)}
            className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <svg width="64" height="64" viewBox="0 0 64 64" fill="none" className="opacity-20 group-hover:opacity-40 transition-opacity">
              <rect x="4" y="12" width="56" height="44" stroke="#C8A44E" strokeWidth="1" />
              <path d="M4 36 L24 20 L40 32 L60 12" stroke="#C8A44E" strokeWidth="1" />
            </svg>
          </div>
        )}
        {/* Бейдж сделки и значки вариантов покупки — одной строкой у левого
            верхнего угла фото (см. .object-card__pills в globals.css) */}
        <span className="object-card__pills">
          <span className="object-card__pill">{t.typeLabels[obj.type]}</span>
          {badges.map((badge) => (
            <span key={badge} className="object-card__badge">{badge}</span>
          ))}
        </span>
        <div className="object-card__overlay" />
        <div className="object-card__price-wrap absolute bottom-3 left-4 right-4 z-10">
          <div className="object-card__price text-[30px] leading-tight font-[family-name:var(--font-display)] font-semibold text-[var(--card-price-fg)]">
            {obj.price?.toLocaleString(t.locale)} {obj.type === 'rent' ? t.catalog.perMonth : obj.type === 'daily' ? t.catalog.perDay : t.catalog.currency}
          </div>
        </div>
      </div>

      {/* flex-1 + mt-auto: карточки в ряду одной высоты, блок агента прижат к низу.
          Классы-крючки (object-card__body и далее) — для компактного варианта
          карточки в блоке «Актуальные объекты» на главной (см. globals.css) */}
      <div className="object-card__body flex flex-1 flex-col px-4 pt-3 pb-3">
        <h3 className="text-lg font-[family-name:var(--font-display)] text-[var(--n15-white)] mb-1 group-hover:text-[var(--n15-gold)] transition-colors">
          {obj.title}
        </h3>
        <p className="object-card__addr text-xs text-[var(--n15-muted)] mb-1.5">
          {/* Адрес карточки: товарищество, район города (или район республики),
              населённый пункт, улица. Номера дома в карточке нет — точный
              адрес объекта уточняет агент (см. publicAddressParts) */}
          {publicAddressParts(obj.address).join(', ')}
        </p>
        {meta && <p className="object-card__meta text-[10px] tracking-[0.18em] uppercase text-[var(--n15-muted)] mb-2">{meta}</p>}
        {(obj.agent?.name || isOfficeObject) && (
          <div className="object-card__agent flex items-center gap-2 mt-auto pt-2">
            {!isOfficeObject && obj.agent?.photo?.url ? (
              <img src={obj.agent.photo.sizes?.thumbnail?.url || obj.agent.photo.url} alt={obj.agent.name} style={focalPosition(obj.agent.photo.focalPoint)} className="w-7 h-7 rounded-full object-cover" />
            ) : (
              // Знак офиса — без засечек, как в заявке; инициалы агента
              // остаются прежним фирменным шрифтом
              <span className={`object-card__avatar w-7 h-7 rounded-full bg-[var(--n15-charcoal)] border border-[var(--n15-gold)]/20 flex items-center justify-center text-[10px] text-[var(--n15-gold)] ${isOfficeObject ? 'font-[family-name:var(--font-body)] tracking-[0.04em]' : 'font-[family-name:var(--font-display)]'}`}>
                {isOfficeObject ? 'N15' : agentInitials}
              </span>
            )}
            <span className="object-card__agent-name text-xs text-[var(--n15-muted)]">
              {isOfficeObject ? t.object.agencyName : obj.agent?.name}
            </span>
          </div>
        )}
      </div>
    </a>
  )
}
