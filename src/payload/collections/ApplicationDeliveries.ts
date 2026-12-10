import type { CollectionConfig } from 'payload'

/**
 * Журнал недоставленных заявок (см. src/lib/application-notify.ts).
 *
 * Одна запись — заявка с сайта, уведомление о которой не удалось доставить
 * ответственному агенту или общему ящику агентства: почта не подключена,
 * SMTP не принял письмо, у получателя нет адреса. Заявка в CRM при этом
 * сохранена — журнал нужен, чтобы её не потеряли и связались с клиентом
 * вручную.
 *
 * Записи создаёт только сервер (overrideAccess). Администратору журнал
 * доступен для чтения и удаления — это история, а не ручной реестр.
 * Успешная повторная доставка (если она когда-нибудь появится) удаляет
 * запись: в журнале остаются только действительно недоставленные заявки.
 */
export const ApplicationDeliveries: CollectionConfig = {
  slug: 'application-deliveries',
  labels: { singular: 'Недоставленная заявка', plural: 'Недоставленные заявки' },
  admin: {
    useAsTitle: 'title',
    group: 'Агентство',
    defaultColumns: ['title', 'recipient', 'agent', 'attempts', 'createdAt'],
    description:
      'Заявки с сайта, уведомление о которых не удалось отправить: почта не подключена, SMTP не принял письмо или у получателя нет адреса. Сама заявка сохранена в CRM — свяжитесь с клиентом вручную.',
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
      // Заголовок для списка админки: «Заявка #123 → агент@почта»
      name: 'title',
      type: 'text',
      label: 'Запись',
      required: true,
      admin: { readOnly: true },
    },
    {
      name: 'application',
      type: 'relationship',
      label: 'Заявка',
      relationTo: 'applications',
      required: true,
      index: true,
    },
    {
      name: 'agent',
      type: 'relationship',
      label: 'Ответственный агент',
      relationTo: 'agents',
      admin: {
        readOnly: true,
        description: 'Пусто — заявку ещё никто не забрал, уведомление шло в общий ящик',
      },
    },
    {
      name: 'channel',
      type: 'select',
      label: 'Канал',
      required: true,
      defaultValue: 'email',
      options: [{ label: 'Электронная почта', value: 'email' }],
    },
    {
      name: 'recipient',
      type: 'text',
      label: 'Получатель',
      admin: {
        readOnly: true,
        description: 'Адрес, на который пытались отправить уведомление',
      },
    },
    {
      name: 'reason',
      type: 'textarea',
      label: 'Причина',
      required: true,
      admin: {
        readOnly: true,
        description: 'Что ответила почта или почему отправка не состоялась',
      },
    },
    {
      name: 'attempts',
      type: 'number',
      label: 'Попыток',
      defaultValue: 1,
      admin: { readOnly: true },
    },
    {
      name: 'lastAttemptAt',
      type: 'date',
      label: 'Последняя попытка',
      admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
  ],
  timestamps: true,
}
