# Instagram API with Unified Login (системный пользователь Meta)

Официальный способ подключения Instagram через **Facebook Login for Business**
и конфигурацию Meta (`config_id`). В отличие от Instagram Login, вход идёт на
`www.facebook.com`, а токен выписывается **системному пользователю** бизнес-
портфолио. Для выгрузки публикаций в Telegram нужен только токен и Instagram
User ID — они и сохраняются в CRM.

Этот способ добавлен **отдельно** и не меняет существующий Instagram Login,
ручные токены Facebook Login и настройки Telegram.

## Чем отличается от Instagram Login

| | Instagram Login | Unified Login |
|---|---|---|
| Вход | `www.instagram.com` | `www.facebook.com/dialog/oauth` |
| Реквизиты | Instagram App ID/Secret | Meta App ID/Secret + `config_id` |
| Права | параметр `scope` в URL | заданы в конфигурации Meta |
| Токен | Instagram long-lived, 60 дней, продлевается | системный токен (SUAT), может быть бессрочным |
| Продление | `/refresh_access_token` | `ig_refresh_token` не работает; при истечении — повторный вход или перевыпуск в Meta |
| Хосты API | `www.instagram.com`, `api.instagram.com`, `graph.instagram.com` | `www.facebook.com`, `graph.facebook.com` |

## Официальный поток

1. CRM формирует ссылку авторизации:

   ```
   https://www.facebook.com/dialog/oauth
     ?client_id=<Meta App ID>
     &config_id=<Configuration ID>
     &display=popup
     &override_default_response_type=true
     &redirect_uri=<Redirect URI>
     &response_type=code
     &state=<подписанный state>
     &prompt=login
   ```

   Параметр `scope` не передаётся: набор прав определяется выбранной
   конфигурацией (`config_id`) в панели Meta.

2. Meta возвращает `code` на `/api/platforms/instagram/oauth/callback`.

3. Сервер меняет код на токен системного пользователя:

   ```
   GET https://graph.facebook.com/v23.0/oauth/access_token
     ?client_id=<Meta App ID>
     &client_secret=<Meta App Secret>
     &redirect_uri=<тот же Redirect URI>
     &code=<code>
   ```

4. Сервер получает Instagram-аккаунты, назначенные системному пользователю:

   ```
   GET https://graph.facebook.com/v23.0/me/assigned_instagram_accounts
     ?fields=id,username&limit=100&appsecret_proof=<HMAC>
   ```

5. Выбирается аккаунт: целевой `@nedvizhimost_15`; если его нет среди
   назначенных, но аккаунт ровно один — он; если аккаунтов несколько и
   целевого нет — подключение останавливается с кодом `unified_choose`,
   чтобы администратор выбрал назначение в панели Meta.

6. До сохранения выполняется реальное чтение публикаций:

   ```
   GET https://graph.facebook.com/v23.0/<instagram-user-id>/media
     ?fields=id,media_type&limit=3&appsecret_proof=<HMAC>
   ```

   Это проверяет, что в конфигурации действительно есть `instagram_basic`.
   Без него аккаунт находится, но публикации не читаются (`unified_media`).

7. Аккаунт сохраняется в `instagram-accounts` с режимом `unified`, токеном,
   сроком действия и `config_id`.

## Минимальные разрешения

Для зеркалирования публикаций достаточно **`instagram_basic`** (чтение
профиля и медиа). Публикация, сообщения и реклама не запрашиваются. Набор
прав задаётся в конфигурации Meta (`config_id`), а не в коде CRM; CRM не
подставляет никаких дополнительных `scope`.

В панели Meta у конфигурации должны быть:

- право `instagram_basic`;
- выбранный бизнес-актив Instagram `@nedvizhimost_15`.

Если в конфигурацию случайно добавлены `instagram_content_publish`,
`instagram_manage_messages`, `ads_*` и т. п., приложение запросит лишнее —
эти права нужно убрать: для выгрузки они не нужны.

## Безопасность state

- `state` — HMAC-SHA256 от подписанной полезной нагрузки; секрет —
  `INSTAGRAM_OAUTH_STATE_SECRET`, иначе `PAYLOAD_SECRET`.
- Полезная нагрузка: id администратора, время выдачи, случайное значение,
  Redirect URI и способ входа (`instagram` | `unified`).
- Время жизни — 10 минут; проверка подписи выполняется за постоянное время.
- `state` привязан к способу: state от Instagram Login не примет callback
  Unified Login и наоборот.
- Вход одноразовый: после успешного callback state помечается использованным.
- Маршруты `/oauth/start` и `/oauth/callback` доступны только администратору
  CRM.

## Жизнь токена

- Meta может выдать **бессрочный** токен (`expires_in=0`) — CRM показывает
  «Бессрочный».
- Если токен выдан со сроком (`expires_in>0`), CRM сохраняет дату окончания.
  Продление через `ig_refresh_token` для таких токенов не применяется, и
  фоновый проход их не трогает.
- Когда токен истекает, нужно повторить «Подключить через Unified Login» или
  перевыпустить токен системного пользователя в панели Meta. Старый токен при
  ошибке не затирается.
- Instagram Login (60 дней) продолжает продлеваться автоматически, как и
  раньше; Unified-аккаунты в этот цикл не попадают.

## Настройка в Meta

1. **Приложение.** Meta for Developers → приложение N15 Realty Connect →
   Настройки → Основное. Скопировать **App ID** и **App Secret** (секрет
   показывается по кнопке; в переписку и код его не вставлять).
2. **Конфигурация.** Продукт «Facebook Login for Business» → Конфигурации:
   конфигурация `1837428764247741` (Instagram API — Unified Login).
   Убедиться, что в ней только `instagram_basic` и выбран актив
   `@nedvizhimost_15`.
3. **Redirect URI.** В конфигурации указать
   `https://n15-realty.ru/api/platforms/instagram/oauth/callback` — буква в
   букву, включая схему, домен, путь и отсутствие завершающего слеша.
4. **Режим приложения.** В режиме Development вход разрешён только аккаунтам,
   добавленным в тестировщики/назначенные активы. Для боевого входа включить
   приложение в Live; если Meta требует App Review на `instagram_basic` —
   подать его для права чтения собственного бизнес-актива.
5. **CRM.** «Интеграции площадок» → «Instagram → Telegram» → блок
   «Приложение Meta (Unified Login)»: вставить App ID, App Secret,
   Configuration ID, Redirect URI и целевой аккаунт, сохранить. Нажать
   «Проверить API Meta» (сетевой тест без токенов), затем «Подключить через
   Unified Login».

## Переменные окружения (необязательно)

Настройки CRM имеют приоритет. Сервер также читает:

- `INSTAGRAM_UNIFIED_APP_ID` — Meta App ID (по умолчанию `1535659078624578`);
- `INSTAGRAM_UNIFIED_APP_SECRET` — Meta App Secret (без значения по
  умолчанию — секрет нельзя зашить в код);
- `INSTAGRAM_UNIFIED_CONFIG_ID` — Configuration ID (по умолчанию
  `1837428764247741`);
- `INSTAGRAM_UNIFIED_REDIRECT_URI` — Redirect URI (по умолчанию
  `https://n15-realty.ru/api/platforms/instagram/oauth/callback`);
- `INSTAGRAM_UNIFIED_TARGET_USERNAME` — целевой аккаунт (по умолчанию
  `nedvizhimost_15`);
- `INSTAGRAM_GRAPH_VERSION` — версия Graph API (общая, по умолчанию `v23.0`);
- `INSTAGRAM_OAUTH_STATE_SECRET` — отдельный секрет подписи `state`.

В текущей конфигурации docker эти переменные в контейнер не передаются,
поэтому основной способ — поля в CRM.

## Доступность API Meta с этого сервера (факт)

Проверка `testMetaApi` из CRM и прямой прогон `checkMetaApiReachability()`
показывают:

| Хост | Назначение | Результат |
|---|---|---|
| `www.instagram.com` | вход Instagram Login | доступен |
| `api.instagram.com` | обмен кода Instagram Login | доступен |
| `graph.instagram.com` | публикации Instagram Login | доступен |
| `www.facebook.com` | вход Unified Login | **таймаут** |
| `graph.facebook.com` | токен и публикации Unified Login | **таймаут** |

Блокировка внешняя и не зависит от кода: `graph.facebook.com` не отвечает
даже при подмене DNS на IP Instagram — фильтрация идёт по имени (SNI).
IPv6-маршрута нет. Поэтому **обмен кода и чтение публикаций Unified Login с
этого сервера сейчас невозможны**: пользователь увидит на возврате код
`unified_network`.

Что нужно, чтобы Unified Login заработал:

1. Разрешить исходящие HTTPS-запросы с сервера (и из docker-сети) к
   `www.facebook.com` и `graph.facebook.com` — на уровне firewall, DNS или
   прокси. Достаточно TCP 443 без подмены TLS-имени.
2. Если прямой доступ открыть нельзя — направить запросы через разрешённый
   HTTPS-прокси и задать его в окружении приложения (сейчас прокси в
   `docker-compose.yml` не настроен).
3. Повторить «Проверить API Meta» — оба хоста Unified Login должны стать
   зелёными, затем подключение.

До этого момента действующий способ — **Instagram Login**: его хосты
доступны, вход, токен и выгрузка публикаций работают.

## Дополнительные реквизиты от руководителя

Уже получены и внесены по умолчанию: Meta App ID `1535659078624578`,
Configuration ID `1837428764247741`, Redirect URI.

Для включения Unified Login нужно дополнительно:

1. **Meta App Secret** приложения `1535659078624578` (Настройки → Основное →
   App Secret). Вставить в CRM, в переписке не отправлять.
2. **Подтверждение состава конфигурации** `1837428764247741`: только
   `instagram_basic`, актив `@nedvizhimost_15`.
3. **Режим приложения и доступ:** приложение в Live (или аккаунт добавлен в
   тестировщики/активы для Development); при необходимости — одобренный
   App Review на `instagram_basic`.
4. **Business Portfolio ID** и id системного пользователя (Business settings
   → Пользователи → Системные пользователи) — пригодятся, чтобы перевыпустить
   токен без повторного входа, когда срок действия закончится.
5. **Сетевой доступ** к `www.facebook.com` и `graph.facebook.com` — это
   задача не Meta, а хостинга/сети (см. раздел выше).

Токен бота Telegram и канал `@nedvizhimost15` уже настроены и для Unified
Login не меняются.

## Коды ошибок CRM

- `unified_not_configured` — не задан App Secret (или реквизиты неполные);
- `unified_network` — сервер не достучался до Meta (см. таблицу хостов);
- `unified_exchange` — Meta отклонила код: чаще всего Redirect URI не
  совпадает с настройкой конфигурации;
- `unified_no_account` — системному пользователю не назначен ни один
  Instagram-аккаунт;
- `unified_choose` — аккаунтов несколько и целевого `@nedvizhimost_15` среди
  них нет: выберите актив в конфигурации Meta и повторите;
- `unified_media` — токен получен, но публикации не читаются: в конфигурации
  нет `instagram_basic`;
- `exists` — username уже есть в списке с другим User ID;
- `save` — не удалось записать аккаунт (журнал сервера);
- `state`, `denied`, `forbidden`, `method`, `server` — общие для обоих
  способов.

## Файлы реализации

- `src/lib/instagram-oauth.ts` — ссылка авторизации, обмен кода, список
  аккаунтов, проверка media, подписанный state, проверка хостов Meta;
- `src/lib/instagram-service.ts` — настройки Unified, сохранение аккаунта,
  `appsecret_proof` в запросах `unified`, выгрузка;
- `src/app/api/platforms/instagram/oauth/start/route.ts` — `?method=unified`;
- `src/app/api/platforms/instagram/oauth/callback/route.ts` — ветка Unified;
- `src/app/api/platforms/instagram/route.ts` — действие `testMetaApi`;
- `src/components/crm/InstagramMirror.tsx` — блоки подключения и реквизитов;
- `src/payload/globals/InstagramSettings.ts` — поля Unified Login;
- `src/payload/collections/InstagramAccounts.ts` — режим `unified`,
  `oauthConfigId`, `tokenNonExpiring`.
