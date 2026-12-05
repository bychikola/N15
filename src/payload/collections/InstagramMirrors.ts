import type { CollectionConfig } from 'payload'

/**
 * Журнал выгрузки Instagram → Telegram.
 *
 * Одна запись — одна публикация Instagram. mediaId уникален: повторный проход
 * не отправит ту же запись второй раз, даже если Instagram отдаёт её в списке
 * ещё раз. Здесь же хранятся исходные данные (подпись, ссылка, медиа), чтобы
 * повторить неудачную отправку без нового запроса к Instagram, и id сообщений
 * Telegram для разбора.
 *
 * Записи создаёт и обновляет сервер (overrideAccess). Администратору коллекция
 * доступна только для чтения — это журнал, а не ручной реестр.
 */
export const InstagramMirrors: CollectionConfig = {
  slug: 'instagram-mirrors',
  labels: { singular: 'Публикация Instagram', plural: 'Журнал Instagram → Telegram' },
  admin: {
    useAsTitle: 'mediaId',
    group: 'Интеграции площадок',
    defaultColumns: ['status', 'accountUsername', 'mediaType', 'publishedAt', 'sentAt', 'attempts'],
    description:
      'Что уже выгружено из Instagram в Telegram: статус, id сообщений и ошибки. Заполняется автоматически при синхронизации.',
  },
  access: {
    read: ({ req: { user } }) => user?.role === 'admin',
    // Журнал ведёт сервер; вручную записи не создаются и не правятся
    create: () => false,
    update: () => false,
    delete: ({ req: { user } }) => user?.role === 'admin',
  },
  fields: [
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'instagram-accounts',
      label: 'Аккаунт-источник',
      index: true,
    },
    {
      name: 'accountUsername',
      type: 'text',
      label: 'Имя аккаунта',
      admin: { readOnly: true, description: 'Сохраняется на случай удаления аккаунта из справочника' },
    },
    {
      name: 'mediaId',
      type: 'text',
      label: 'ID публикации Instagram',
      required: true,
      unique: true,
      index: true,
      admin: { readOnly: true },
    },
    {
      name: 'mediaType',
      type: 'text',
      label: 'Тип медиа',
      admin: { readOnly: true, description: 'IMAGE, VIDEO или CAROUSEL_ALBUM' },
    },
    {
      name: 'productType',
      type: 'text',
      label: 'Тип публикации',
      admin: { readOnly: true, description: 'Например, REELS' },
    },
    {
      name: 'permalink',
      type: 'text',
      label: 'Ссылка на оригинал',
      admin: { readOnly: true },
    },
    {
      name: 'caption',
      type: 'textarea',
      label: 'Описание',
      admin: { readOnly: true },
    },
    {
      name: 'publishedAt',
      type: 'date',
      label: 'Опубликовано в Instagram',
      admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    { name: 'mediaUrl', type: 'text', label: 'Медиа', admin: { readOnly: true } },
    { name: 'thumbnailUrl', type: 'text', label: 'Превью', admin: { readOnly: true } },
    {
      name: 'children',
      type: 'json',
      label: 'Медиа карусели',
      admin: { readOnly: true, description: 'Список дочерних фото/видео карусели' },
    },
    {
      name: 'status',
      type: 'select',
      label: 'Статус',
      required: true,
      defaultValue: 'pending',
      index: true,
      options: [
        { label: 'Ожидает отправки', value: 'pending' },
        { label: 'Отправлено в Telegram', value: 'sent' },
        { label: 'Пропущено (исходная запись)', value: 'skipped' },
        { label: 'Ошибка отправки', value: 'error' },
      ],
    },
    { name: 'attempts', type: 'number', label: 'Попыток', defaultValue: 0, admin: { readOnly: true } },
    { name: 'telegramChatId', type: 'text', label: 'Канал Telegram', admin: { readOnly: true } },
    { name: 'telegramMessageIds', type: 'json', label: 'ID сообщений Telegram', admin: { readOnly: true } },
    { name: 'sentAt', type: 'date', label: 'Отправлено', admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } } },
    { name: 'error', type: 'textarea', label: 'Ошибка', admin: { readOnly: true } },
  ],
  timestamps: true,
}
