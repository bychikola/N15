import type { CollectionConfig, FieldHook } from 'payload'
import { INSTAGRAM_API_MODE_LABELS } from '@/lib/instagram'

// Аккаунты-источники для выгрузки Instagram → Telegram.
//
// Коллекция может хранить несколько страниц одновременно: действующую
// офисную страницу и дополнительный аккаунт @n15.realty. Каждый аккаунт
// включается отдельно, поэтому подключение нового не меняет и не отключает
// уже работающий источник.
//
// Токен доступа — секрет: наружу не отдаём (access.read: false), сервер
// читает его через Local API с overrideAccess. Пустое поле в форме не стирает
// сохранённый токен — для отключения есть отдельная галочка.
const secretRead = (): false => false

const keepTokenIfEmpty: FieldHook = ({ value, originalDoc }) => {
  if (typeof value === 'string' && value.trim() !== '') return value
  const current = (originalDoc as { accessToken?: string } | undefined)?.accessToken
  return current || value
}

export const InstagramAccounts: CollectionConfig = {
  slug: 'instagram-accounts',
  labels: { singular: 'Аккаунт Instagram', plural: 'Аккаунты Instagram' },
  admin: {
    useAsTitle: 'label',
    group: 'Интеграции площадок',
    defaultColumns: ['enabled', 'label', 'username', 'apiMode', 'lastSyncAt', 'lastError'],
    description:
      'Источники публикаций: аккаунты Instagram, из которых новые записи уходят в Telegram. Несколько аккаунтов работают независимо.',
  },
  access: {
    // Токены доступа к Instagram — только администратор
    read: ({ req: { user } }) => user?.role === 'admin',
    create: ({ req: { user } }) => user?.role === 'admin',
    update: ({ req: { user } }) => user?.role === 'admin',
    delete: ({ req: { user } }) => user?.role === 'admin',
  },
  fields: [
    {
      name: 'enabled',
      type: 'checkbox',
      label: 'Выгружать публикации этого аккаунта',
      defaultValue: false,
      admin: {
        description: 'Выключить — аккаунт останется в списке, но новые публикации в Telegram не пойдут',
      },
    },
    {
      name: 'label',
      type: 'text',
      label: 'Название источника',
      required: true,
      admin: { description: 'Как источник называется в CRM, например: «Офисная страница» или «N15 Realty»' },
    },
    {
      name: 'username',
      type: 'text',
      label: 'Имя аккаунта Instagram',
      required: true,
      index: true,
      admin: { description: 'Без @: например, n15.realty' },
    },
    {
      name: 'igUserId',
      type: 'text',
      label: 'ID аккаунта Instagram',
      required: true,
      index: true,
      admin: {
        description:
          'Числовой Instagram user id профессионального аккаунта (Business/Creator). Его отдаёт Graph API: GET /me?fields=id,username',
      },
    },
    {
      name: 'apiMode',
      type: 'select',
      label: 'Способ доступа',
      defaultValue: 'instagram',
      options: (Object.keys(INSTAGRAM_API_MODE_LABELS) as (keyof typeof INSTAGRAM_API_MODE_LABELS)[]).map((value) => ({
        label: INSTAGRAM_API_MODE_LABELS[value],
        value,
      })),
      admin: {
        description:
          'Instagram Login — отдельный вход через Instagram (токен graph.instagram.com). Facebook Login — если аккаунт уже привязан к странице Facebook и выдан токен graph.facebook.com. Unified Login — токен системного пользователя бизнес-портфолио (Instagram API with Unified Login, graph.facebook.com). Существующую привязку менять не нужно.',
      },
    },
    {
      name: 'accessToken',
      type: 'text',
      label: 'Токен доступа',
      access: { read: secretRead },
      hooks: { beforeChange: [keepTokenIfEmpty] },
      admin: {
        autoComplete: 'new-password',
        description:
          'Долгоживущий токен с правом instagram_business_basic (Instagram Login), instagram_basic + pages_read_engagement (Facebook Login) или токен системного пользователя Unified Login с правом instagram_basic. Токен не показывается: чтобы не менять его, оставьте поле пустым.',
      },
    },
    {
      name: 'destinationChatId',
      type: 'text',
      label: 'Канал назначения для этого аккаунта',
      admin: {
        description: 'Если пусто — используется канал из «Instagram → Telegram». Позволяет вести разные аккаунты в разные каналы.',
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'publishExistingOnFirstRun',
          type: 'checkbox',
          label: 'При первом запуске выгрузить последние публикации',
          defaultValue: false,
          admin: {
            description: 'Выключено — текущие публикации только запоминаются, в Telegram уйдут следующие новые. Включено — при первом проходе отправится несколько последних.',
          },
        },
        {
          name: 'initialPostLimit',
          type: 'number',
          label: 'Сколько последних при первом запуске',
          defaultValue: 1,
          min: 1,
          max: 5,
          admin: { description: 'От 1 до 5. Действует только при включённой галочке выше и только при первом запуске.' },
        },
      ],
    },
    { name: 'tokenRefreshedAt', type: 'date', label: 'Токен обновлён', admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } } },
    {
      name: 'tokenExpiresAt',
      type: 'date',
      label: 'Токен действует до',
      admin: {
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        description:
          'Для Instagram Login: долгоживущий токен продлевается автоматически примерно за 30 дней до этой даты. Для Unified Login: срок задаёт конфигурация Meta; пусто — бессрочный токен или срок не указан.',
      },
    },
    {
      name: 'tokenNonExpiring',
      type: 'checkbox',
      label: 'Токен без срока действия',
      defaultValue: false,
      admin: {
        readOnly: true,
        description: 'Unified Login: Meta вернула expires_in = 0 — токен системного пользователя бессрочный',
      },
    },
    {
      name: 'oauthConfigId',
      type: 'text',
      label: 'Configuration ID (config_id)',
      admin: {
        readOnly: true,
        description: 'С какой конфигурацией Unified Login получен токен — для аудита и перевыпуска',
      },
    },
    {
      name: 'tokenRefreshAttemptAt',
      type: 'date',
      label: 'Последняя попытка обновления токена',
      admin: {
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        description: 'Повторная попытка — не чаще раза в сутки, чтобы не дёргать Instagram на каждом проходе',
      },
    },
    {
      name: 'tokenRefreshError',
      type: 'textarea',
      label: 'Ошибка обновления токена',
      admin: { readOnly: true, description: 'Пусто — последнее обновление прошло без ошибок' },
    },
    { name: 'lastSyncAt', type: 'date', label: 'Последняя синхронизация', admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } } },
    {
      name: 'lastError',
      type: 'textarea',
      label: 'Последняя ошибка',
      admin: { readOnly: true, description: 'Пусто — последний проход прошёл без ошибок' },
    },
  ],
  timestamps: true,
}
