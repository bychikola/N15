import { buildConfig } from 'payload'
import { ru } from '@payloadcms/translations/languages/ru'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import sharp from 'sharp'

import { Objects } from './collections/Objects'
import { Agents } from './collections/Agents'
import { Tasks } from './collections/Tasks'
import { Customers } from './collections/Customers'
import { Emails } from './collections/Emails'
import { MailAttachments } from './collections/MailAttachments'
import { AgentTasks } from './collections/AgentTasks'
import { Applications } from './collections/Applications'
import { Messages } from './collections/Messages'
import { Blog } from './collections/Blog'
import { News } from './collections/News'
// «Новости на проверку» — отдельный раздел админки: ручной реестр официальных
// документов со статусом документа, номером и датой вступления в силу.
// Не связан с автосбором RSS и публикацией в блог (см. News.ts и NewsReviews.ts)
import { NewsReviews } from './collections/NewsReviews'
import { Pages } from './collections/Pages'
import { Users } from './collections/Users'
import { Media } from './collections/Media'
import { MarketListings } from './collections/MarketListings'
// «Реклама на сайте»: рекламодатели, рекламные материалы (с маркировкой
// «Реклама»), заявки с формы страницы /advertising и закрытое хранилище
// материалов заявок (см. src/lib/advertising.ts, src/lib/advertising-legal.ts)
import { Advertisers } from './collections/Advertisers'
import { Advertisements } from './collections/Advertisements'
import { AdvertisingRequests } from './collections/AdvertisingRequests'
import { AdvertisingMaterials } from './collections/AdvertisingMaterials'
// «Доска объявлений»: объявления частных лиц и агентства отдельно от каталога
// (см. src/lib/board.ts) — открытые объявления и закрытое хранилище фото
// до модерации
import { BoardAds } from './collections/BoardAds'
import { BoardMaterials } from './collections/BoardMaterials'
// «Юридическая экспертиза объекта»: закрытые хранилища документов и отчётов —
// доступ только через маршруты /api/objects/legal/* (см. src/lib/legal-service.ts)
import { LegalDocuments } from './collections/LegalDocuments'
import { LegalReports } from './collections/LegalReports'
// «Межрегиональная недвижимость»: справочник регионов и населённых пунктов
// (страница /interregional, фильтр «Город» каталога). Пустые коллекции при
// старте заполняет список из кода — см. src/lib/interregional-service.ts
import { Regions } from './collections/Regions'
import { Settlements } from './collections/Settlements'
// «Статистика сайта»: обезличенные посещения сайта для закрытого раздела CRM
// (см. src/lib/site-stats.ts, src/app/crm/site-stats)
import { SiteVisits } from './collections/SiteVisits'
// «Аналитика → Посетители» и «Интерес к объектам»: карточки посетителей и их
// действия на сайте (см. src/lib/visitor-tracking.ts, src/app/crm/visitors)
import { Visitors } from './collections/Visitors'
import { VisitorEvents } from './collections/VisitorEvents'
// Журнал доступа к отчётам по посетителям (ст. 19 152-ФЗ, см.
// src/lib/analytics-access.ts)
import { AnalyticsAccess } from './collections/AnalyticsAccess'
// «Заявки собственников»: предложения объектов от владельцев — до проверки
// администратором в каталог не попадают, фото лежат в закрытом хранилище
// (см. src/lib/owner-applications.ts, src/lib/owner-service.ts)
import { OwnerApplications } from './collections/OwnerApplications'
import { OwnerMaterials } from './collections/OwnerMaterials'
// «Ссылки управления»: защищённый доступ собственника к своему объявлению
// без личного кабинета (см. src/lib/owner-manage-link.ts)
import { OwnerManageLinks } from './collections/OwnerManageLinks'
// «Источники объектов»: очередь кандидатов из разрешённых источников. В каталог
// объект попадает только после явного решения сотрудника — автосбор чужих
// объявлений запрещён (см. src/lib/object-sources.ts)
import { SourceObjects } from './collections/SourceObjects'
// «Застройщики»: карточки компаний-застройщиков и их жилые комплексы
// (см. src/payload/collections/Developers.ts, Complexes.ts). Справочник
// внутренний — раздел CRM /crm/developers, поля «Застройщик» и «Жилой
// комплекс» в карточке объекта
import { Developers } from './collections/Developers'
import { Complexes } from './collections/Complexes'
// PDF-документы ЖК — презентации и планировки (см. ComplexDocuments.ts)
import { ComplexDocuments } from './collections/ComplexDocuments'
// «Отзывы клиентов»: отзывы посетителей с сайта — на публичную страницу
// /reviews попадают только после проверки в CRM (раздел /crm/reviews,
// см. src/lib/reviews.ts, src/lib/review-service.ts)
import { Reviews } from './collections/Reviews'
// «Instagram → Telegram»: аккаунты-источники и журнал автоматической выгрузки
// новых публикаций (фото, карусели, Reels) в Telegram-канал. Существующую
// публикацию объявлений на площадки это не затрагивает (см. src/lib/instagram.ts,
// instagram-service.ts)
import { InstagramAccounts } from './collections/InstagramAccounts'
import { InstagramMirrors } from './collections/InstagramMirrors'
// «Мониторинг доступности»: журнал сбоев главной, каталога, карточек, API и
// SSL с временем восстановления (см. src/lib/availability-service.ts)
import { MonitoringIncidents } from './collections/MonitoringIncidents'
// «Недоставленные заявки»: журнал уведомлений агентам, которые не ушли
// (почта не подключена, SMTP не принял письмо). Сама заявка сохраняется в CRM
// (см. src/lib/application-notify.ts)
import { ApplicationDeliveries } from './collections/ApplicationDeliveries'
import { seedInterregional } from '@/lib/interregional-service'
// Перевод старых объектов на человекочитаемые публичные адреса
// (см. src/lib/object-slug-backfill.ts)
import { startObjectSlugBackfill } from '@/lib/object-slug-backfill'
// Фоновая разметка уже загруженных фото знаком N15
// (см. src/lib/media-marking-job.ts)
import { startWatermarkBackfill } from '@/lib/media-marking-job'
import { SiteSettings } from './globals/SiteSettings'
import { MailSettings } from './globals/MailSettings'
import { AgentSettings } from './globals/AgentSettings'
// «Новости (автосбор)»: состояние чтения официальных RSS-каналов
// (см. src/lib/news.ts и news-service.ts)
import { NewsSettings } from './globals/NewsSettings'
// «Интеграции площадок»: доступы к официальным каналам Авито/ЦИАН/Домклика
// и результаты проверок соединения (см. src/lib/platform-integration-service.ts)
import { PlatformSettings } from './globals/PlatformSettings'
// «Instagram → Telegram»: выключатель выгрузки, канал назначения и токен бота
// (см. src/lib/instagram-service.ts)
import { InstagramSettings } from './globals/InstagramSettings'
// «Источники объектов»: какие разрешённые источники включены и какие доступы
// заданы (см. src/lib/object-sources.ts, object-source-service.ts). Забор пока
// не реализован, объекты не загружаются
import { ObjectSourceSettings } from './globals/ObjectSourceSettings'
// Выключатель мониторинга, получатель уведомлений и отчёт последней проверки
// (см. src/lib/availability-service.ts)
import { MonitoringSettings } from './globals/MonitoringSettings'
// Форматы и предел размера фото — общие для браузера и сервера
// (см. src/lib/photo-rules.ts)
import { PHOTO_FORMATS_LABEL, PHOTO_MAX_BYTES, PHOTO_MAX_LABEL } from '@/lib/photo-rules'

export default buildConfig({
  secret: process.env.PAYLOAD_SECRET || 'n15-dev-secret-change-in-production',
  serverURL: process.env.NEXT_PUBLIC_SERVER_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000'),
  // Админка живёт на поддомене — его origin тоже должен быть доверенным,
  // иначе POST-запросы (создание/редактирование) падают с 403 «You are not allowed».
  csrf: [
    'http://localhost:3000',
    process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000',
    ...(process.env.NEXT_PUBLIC_ADMIN_URL ? [process.env.NEXT_PUBLIC_ADMIN_URL] : []),
  ],
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: './src',
    },
    // Логотип и значок админки — тот же фирменный файл N15, что на сайте и в
    // CRM (см. src/lib/brand.json). Без этого Payload рисует свой логотип.
    components: {
      graphics: {
        Logo: './components/admin/BrandLogoGraphic',
        Icon: './components/admin/BrandIcon',
      },
    },
  },
  // Секретный маршрут админки (задаётся в .env на сервере; локально — /admin)
  routes: {
    admin: process.env.ADMIN_ROUTE || '/admin',
  },
  // Предел размера загружаемого файла: у коллекции в Payload v3 такого
  // параметра нет — разбор multipart настраивается здесь (limits — опции
  // busboy, abortOnLimit — что делать при превышении). Без abortOnLimit
  // разбор молча отдаёт усечённый файл (truncated), а без лимита запрос на
  // сотни мегабайт съедает память контейнера на VPS (~2 ГБ). Предел общий
  // для приложения, но коллекция с загрузкой файлов одна — media
  // (см. src/payload/collections/Media.ts, лимиты — src/lib/photo-rules.ts).
  bodyParser: {
    limits: { fileSize: PHOTO_MAX_BYTES },
  },
  upload: {
    abortOnLimit: true,
    responseOnLimit: `Файл больше ${PHOTO_MAX_LABEL} — допустимы ${PHOTO_FORMATS_LABEL} до ${PHOTO_MAX_LABEL}`,
  },
  collections: [Users, Media, Objects, Agents, Applications, Tasks, Messages, Blog, News, NewsReviews, Pages, Customers, Emails, MailAttachments, AgentTasks, MarketListings, LegalDocuments, LegalReports, Advertisers, Advertisements, AdvertisingRequests, AdvertisingMaterials, BoardAds, BoardMaterials, Regions, Settlements, SiteVisits, Visitors, VisitorEvents, AnalyticsAccess, OwnerApplications, OwnerMaterials, OwnerManageLinks, SourceObjects, Developers, Complexes, ComplexDocuments, Reviews, InstagramAccounts, InstagramMirrors, MonitoringIncidents, ApplicationDeliveries],
  globals: [SiteSettings, MailSettings, AgentSettings, NewsSettings, PlatformSettings, InstagramSettings, ObjectSourceSettings, MonitoringSettings],
  editor: lexicalEditor(),
  i18n: {
    // Интерфейс админки — только на русском (без переключателя языков)
    supportedLanguages: { ru },
    fallbackLanguage: 'ru',
  },
  db: process.env.DATABASE_URI
    ? postgresAdapter({
        pool: { connectionString: process.env.DATABASE_URI },
      })
    : sqliteAdapter({
        client: {
          url: process.env.DATABASE_URL || 'file:./n15.db',
        },
      }),
  typescript: {
    outputFile: './src/payload-types.ts',
  },
  // Первый запуск на пустой базе: заполняем справочник межрегиональной
  // недвижимости списком из кода. Если в regions уже есть записи, сид ничего
  // не делает — справочник ведётся в CRM, а не в коде (см.
  // src/lib/interregional-service.ts). Ошибка сида старт не роняет: страницы
  // просто покажут пустой справочник, а сид повторится при следующем запуске.
  onInit: async (payload) => {
    try {
      const created = await seedInterregional(payload)
      if (created > 0) {
        console.log(`[interregional] справочник заполнен: записей — ${created}`)
      }
    } catch (e) {
      console.error('[interregional] не удалось заполнить справочник:', e)
    }
    // Фоновая разметка фотографий утверждённым знаком N15: задача ставит знак
    // на снимки без него и заменяет прежние версии (кириллический «Н15» и
    // нарисованный знак прошлой задачи) из чистого кадра. Идёт порциями и в
    // фоне, старт приложения её не ждёт (см. src/lib/media-marking-job.ts и
    // docs/brand-audit.md).
    startWatermarkBackfill(payload)
    // Перевод старых объектов на публичные адреса вида
    // «kvartira-vesennyaya-40m2-a1b2c3»: карточки с прежним служебным slug
    // (object-<uuid>) или без него переименовываются в фоне при старте.
    // Выключается переменной окружения OBJECT_SLUG_BACKFILL=off
    startObjectSlugBackfill(payload)
  },
  sharp,
})
