import type { CollectionConfig } from 'payload'

/**
 * Журнал доступности N15 (см. src/lib/availability-service.ts).
 *
 * Одна запись — один сбой: когда начался, какая проверка упала, что ответил
 * сайт, сколько длился и когда восстановился. Повторные проверки во время
 * сбоя обновляют ту же запись (failures, lastCheckedAt), а не плодят дубли.
 * Уведомление администратору уходит на второй подряд ошибке; отметка об
 * отправке — notifiedAt, чтобы не спамить каждые 5 минут.
 *
 * Записи создаёт и обновляет сервер (overrideAccess). Администратору журнал
 * доступен только для чтения и удаления — это история, а не ручной реестр.
 */
export const MonitoringIncidents: CollectionConfig = {
  slug: 'monitoring-incidents',
  labels: { singular: 'Сбой доступности', plural: 'Мониторинг доступности' },
  admin: {
    useAsTitle: 'url',
    group: 'Система',
    defaultColumns: ['target', 'status', 'startedAt', 'resolvedAt', 'durationSeconds', 'failures'],
    description:
      'История сбоев сайта: проверки главной, каталога, карточки объекта, API и SSL каждые 5 минут. Открытый сбой закрывается автоматически, когда проверка снова проходит; время восстановления — в поле «Длительность».',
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
      name: 'target',
      type: 'select',
      label: 'Что проверяли',
      required: true,
      index: true,
      options: [
        { label: 'Главная', value: 'home' },
        { label: 'Каталог', value: 'catalog' },
        { label: 'Карточка объекта', value: 'object' },
        { label: 'API', value: 'api' },
        { label: 'SSL-сертификат', value: 'ssl' },
      ],
    },
    {
      name: 'url',
      type: 'text',
      label: 'Адрес проверки',
      required: true,
      admin: { readOnly: true },
    },
    {
      name: 'status',
      type: 'select',
      label: 'Состояние',
      required: true,
      defaultValue: 'open',
      index: true,
      options: [
        { label: 'Сбой продолжается', value: 'open' },
        { label: 'Восстановлено', value: 'resolved' },
      ],
    },
    {
      name: 'startedAt',
      type: 'date',
      label: 'Начало сбоя',
      required: true,
      admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'resolvedAt',
      type: 'date',
      label: 'Восстановлено',
      admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'durationSeconds',
      type: 'number',
      label: 'Длительность, с',
      admin: {
        readOnly: true,
        description: 'Время от первой ошибки до успешной проверки. В уведомлении показывается в минутах и секундах.',
      },
    },
    {
      name: 'failures',
      type: 'number',
      label: 'Ошибок подряд',
      defaultValue: 1,
      admin: { readOnly: true },
    },
    {
      name: 'lastCheckedAt',
      type: 'date',
      label: 'Последняя проверка',
      admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    { name: 'lastStatusCode', type: 'number', label: 'HTTP-код', admin: { readOnly: true } },
    { name: 'lastLatencyMs', type: 'number', label: 'Ответ, мс', admin: { readOnly: true } },
    { name: 'lastError', type: 'textarea', label: 'Последняя ошибка', admin: { readOnly: true } },
    {
      name: 'notifiedAt',
      type: 'date',
      label: 'Уведомление отправлено',
      admin: {
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        description: 'Когда администратор получил сообщение в Telegram об этом сбое',
      },
    },
    {
      name: 'notificationError',
      type: 'textarea',
      label: 'Ошибка уведомления',
      admin: {
        readOnly: true,
        description: 'Заполняется, если Telegram не принял сообщение; следующая ошибка повторит отправку',
      },
    },
  ],
  timestamps: true,
}
