import type { FieldHook, GlobalConfig } from 'payload'

// «Instagram → Telegram»: общие настройки автоматической выгрузки.
//
// Аккаунты-источники лежат в отдельной коллекции instagram-accounts (их может
// быть несколько: действующая офисная страница и дополнительный @n15.realty).
// Здесь — выключатель автоматической выгрузки, канал назначения и токен бота.
//
// Токен бота — секрет: наружу не отдаём (access.read: false), иначе он утекал
// бы в ответе /api/globals/instagram-settings в браузер. Сервер читает его
// через Local API с overrideAccess (см. src/lib/instagram-service.ts). Если
// токен здесь не задан, сервис берёт бота из «Интеграций площадок»
// (platform-settings.telegram.token) — существующая привязка не меняется.
const secretRead = (): false => false

// Пустое поле в админке не должно стирать сохранённый токен: форма не
// показывает прежнее значение, поэтому при сохранении других полей оно
// приходит пустым.
const keepBotTokenIfEmpty: FieldHook = ({ value, originalDoc }) => {
  if (typeof value === 'string' && value.trim() !== '') return value
  const current = (originalDoc as { botToken?: string } | undefined)?.botToken
  return current || value
}

// То же для Instagram App Secret: пустое поле в админке не стирает секрет
const keepOAuthSecretIfEmpty: FieldHook = ({ value, originalDoc }) => {
  if (typeof value === 'string' && value.trim() !== '') return value
  const current = (originalDoc as { oauthAppSecret?: string } | undefined)?.oauthAppSecret
  return current || value
}

// И для Meta App Secret приложения Unified Login
const keepUnifiedSecretIfEmpty: FieldHook = ({ value, originalDoc }) => {
  if (typeof value === 'string' && value.trim() !== '') return value
  const current = (originalDoc as { unifiedAppSecret?: string } | undefined)?.unifiedAppSecret
  return current || value
}

export const InstagramSettings: GlobalConfig = {
  slug: 'instagram-settings',
  label: 'Instagram → Telegram',
  admin: {
    group: 'Система',
    description:
      'Автоматическая выгрузка новых публикаций Instagram в Telegram через официальный API. Источники (аккаунты Instagram) — в разделе «Аккаунты Instagram». Токен бота не показывается: чтобы не менять его, оставьте поле пустым. Если токен не задан, используется бот из «Интеграций площадок».',
  },
  access: {
    // В настройках лежит токен бота — читать и менять может только администратор
    read: ({ req: { user } }) => user?.role === 'admin',
    update: ({ req: { user } }) => user?.role === 'admin',
  },
  fields: [
    {
      type: 'tabs',
      tabs: [
        {
          label: 'Выгрузка',
          fields: [
            {
              name: 'enabled',
              type: 'checkbox',
              label: 'Автоматическая выгрузка включена',
              defaultValue: false,
              admin: {
                description:
                  'Выключить — сервер перестанет читать Instagram и публиковать новые записи в Telegram. Уже отправленные публикации и журнал останутся.',
              },
            },
            {
              name: 'destinationChatId',
              type: 'text',
              label: 'Канал Telegram',
              defaultValue: '@nedvizhimost15',
              admin: {
                description:
                  'Куда публиковать новые записи: @имя канала или числовой id вида -100… Бот должен быть администратором канала.',
              },
            },
            {
              name: 'botMode',
              type: 'select',
              label: 'Бот для публикации',
              defaultValue: 'platform',
              options: [
                { label: 'Бот из «Интеграций площадок» (существующая привязка)', value: 'platform' },
                { label: 'Свой бот (токен ниже)', value: 'own' },
              ],
              admin: {
                description:
                  '«Платформенный» режим использует уже подключённого бота Telegram и не меняет существующую привязку. «Свой бот» — отдельный токен, например @Nedvizhimost15Bot.',
              },
            },
            {
              name: 'botToken',
              type: 'text',
              label: 'Токен бота',
              access: { read: secretRead },
              hooks: { beforeChange: [keepBotTokenIfEmpty] },
              admin: {
                autoComplete: 'new-password',
                description:
                  'Токен от @BotFather. Если пусто — используется бот из «Интеграций площадок» (platform-settings.telegram.token). Токен не показывается и не возвращается через API.',
              },
            },
            {
              type: 'row',
              fields: [
                {
                  name: 'botUsername',
                  type: 'text',
                  label: 'Бот (по последней проверке)',
                  admin: { readOnly: true },
                },
                {
                  name: 'destinationTitle',
                  type: 'text',
                  label: 'Канал (по последней проверке)',
                  admin: { readOnly: true },
                },
              ],
            },
            { name: 'botCheckedAt', type: 'date', label: 'Проверка бота и канала', admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } } },
          ],
        },
        {
          label: 'Instagram Login',
          fields: [
            {
              name: 'oauthAppId',
              type: 'text',
              label: 'Instagram App ID',
              admin: {
                description:
                  'Из Meta for Developers → ваше приложение → Instagram → API setup with Instagram login. Это не пароль Instagram: приложение только запрашивает разрешение у владельца аккаунта.',
              },
            },
            {
              name: 'oauthAppSecret',
              type: 'text',
              label: 'Instagram App Secret',
              access: { read: secretRead },
              hooks: { beforeChange: [keepOAuthSecretIfEmpty] },
              admin: {
                autoComplete: 'new-password',
                description:
                  'Секрет приложения из того же раздела Meta. Хранится только на сервере, не показывается и не возвращается через API. Чтобы не менять сохранённый секрет, оставьте поле пустым.',
              },
            },
            {
              name: 'oauthRedirectUri',
              type: 'text',
              label: 'Redirect URI',
              admin: {
                description:
                  'Должен буквально совпадать с Valid OAuth Redirect URI в Meta → Instagram → API setup with Instagram login. Пусто — используется адрес текущего домена CRM плюс /api/platforms/instagram/oauth/callback.',
              },
            },
            {
              name: 'oauthScopes',
              type: 'text',
              label: 'Права (scopes)',
              defaultValue: 'instagram_business_basic',
              admin: {
                description:
                  'Через запятую. Для чтения публикаций достаточно instagram_business_basic. Расширяйте список только если Meta подтвердила дополнительные права.',
              },
            },
          ],
        },
        {
          label: 'Unified Login',
          fields: [
            {
              type: 'row',
              fields: [
                {
                  name: 'unifiedAppId',
                  type: 'text',
                  label: 'Meta App ID',
                  admin: {
                    description:
                      'App ID приложения N15 Realty Connect (не Instagram App ID и не секрет). Пусто — используется 1535659078624578.',
                  },
                },
                {
                  name: 'unifiedConfigId',
                  type: 'text',
                  label: 'Configuration ID (config_id)',
                  admin: {
                    description:
                      'ID конфигурации Facebook Login for Business из Meta → Instagram → API setup with Unified Login. Пусто — используется 1837428764247741.',
                  },
                },
              ],
            },
            {
              name: 'unifiedAppSecret',
              type: 'text',
              label: 'Meta App Secret',
              access: { read: secretRead },
              hooks: { beforeChange: [keepUnifiedSecretIfEmpty] },
              admin: {
                autoComplete: 'new-password',
                description:
                  'Секрет приложения N15 Realty Connect из Meta for Developers. Хранится только на сервере, не показывается и не возвращается через API. Чтобы не менять сохранённый секрет, оставьте поле пустым.',
              },
            },
            {
              name: 'unifiedRedirectUri',
              type: 'text',
              label: 'Redirect URI',
              admin: {
                description:
                  'Должен буквально совпадать с Redirect URI в конфигурации Unified Login в Meta. Пусто — используется https://n15-realty.ru/api/platforms/instagram/oauth/callback.',
              },
            },
            {
              name: 'unifiedTargetUsername',
              type: 'text',
              label: 'Целевой аккаунт Instagram',
              admin: {
                description:
                  'Без @. Если бизнес-портфолио выделило системному пользователю несколько аккаунтов, подключается этот. Пусто — nedvizhimost_15.',
              },
            },
            {
              type: 'row',
              fields: [
                {
                  name: 'unifiedPermissionsNote',
                  type: 'text',
                  label: 'Права',
                  admin: {
                    readOnly: true,
                    description:
                      'Права задаются не здесь, а в конфигурации Meta (config_id). Для чтения публикаций достаточно instagram_basic; сообщения, комментарии, публикация и реклама не нужны.',
                  },
                },
              ],
            },
          ],
        },
        {
          label: 'Состояние',
          fields: [
            { name: 'lastRunAt', type: 'date', label: 'Последний проход', admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } } },
            { name: 'nextRunAt', type: 'date', label: 'Следующий проход', admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } } },
            {
              name: 'lastReport',
              type: 'textarea',
              label: 'Отчёт последнего прохода',
              admin: { readOnly: true, description: 'Построчно: аккаунт — сколько новых публикаций найдено, отправлено, пропущено и что ответил Telegram' },
            },
          ],
        },
      ],
    },
  ],
}
