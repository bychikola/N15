import type { GlobalConfig } from 'payload'

/**
 * Настройки мониторинга доступности N15 (см. src/lib/availability-service.ts).
 *
 * Проверки идут каждые 5 минут, выключатель — здесь. Адресатов Telegram
 * можно не задавать: получатель определяется автоматически по каналу, в
 * котором бот состоит администратором (создатель канала). Если нужен
 * отдельный чат или группа — впишите их chat_id вручную.
 */
export const MonitoringSettings: GlobalConfig = {
  slug: 'monitoring-settings',
  label: 'Мониторинг доступности',
  admin: {
    group: 'Система',
    description:
      'Автоматическая проверка главной, каталога, карточки объекта, API и SSL каждые 5 минут. Сбои пишутся в раздел «Мониторинг доступности», уведомления уходят администратору в Telegram.',
  },
  access: {
    read: ({ req: { user } }) => user?.role === 'admin',
    update: ({ req: { user } }) => user?.role === 'admin',
  },
  fields: [
    {
      name: 'enabled',
      type: 'checkbox',
      label: 'Мониторинг включён',
      defaultValue: true,
      admin: {
        description: 'Снять галочку — фоновая проверка остановится; журнал и настройки сохранятся',
      },
    },
    {
      name: 'telegramChatId',
      type: 'text',
      label: 'Telegram chat_id администратора',
      admin: {
        description:
          'Кому отправлять уведомления: числовой ID личного чата или группы. Если пусто — получатель определяется автоматически по каналу ниже (создатель канала). Заполняется автоматически после первой отправки.',
      },
    },
    {
      name: 'telegramChatTitle',
      type: 'text',
      label: 'Куда приходят уведомления',
      admin: {
        readOnly: true,
        description: 'Заполняется автоматически: имя чата, в который бот отправил уведомление',
      },
    },
    {
      name: 'telegramChannel',
      type: 'text',
      label: 'Канал для определения администратора',
      defaultValue: '@nedvizhimost15',
      admin: {
        description:
          'Бот должен быть администратором этого канала. Из списка администраторов берётся создатель канала — ему и уходят уведомления, если chat_id не задан вручную.',
      },
    },
    {
      name: 'notifyOnRecovery',
      type: 'checkbox',
      label: 'Сообщать о восстановлении',
      defaultValue: true,
      admin: {
        description: 'Отправлять в Telegram сообщение, когда сбой закончился, с длительностью простоя',
      },
    },
    {
      name: 'sslWarnDays',
      type: 'number',
      label: 'Предупреждать о конце SSL, дней',
      defaultValue: 14,
      min: 1,
      max: 90,
      admin: {
        description: 'Сертификат, которому осталось меньше этого числа дней, считается ошибкой доступности',
      },
    },
    {
      name: 'lastCheckAt',
      type: 'date',
      label: 'Последняя проверка',
      admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'lastReport',
      type: 'textarea',
      label: 'Отчёт последней проверки',
      admin: {
        readOnly: true,
        description: 'Построчно: что проверяли, ответ и время. Заполняется автоматически',
      },
    },
  ],
}
