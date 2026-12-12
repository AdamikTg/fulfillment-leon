# Фулфилмент для Vercel

Сайт для выпуска счетов и актов с общей историей. В этой версии сервер запускается на Express, клиенты, настройки и готовые PDF записываются в базу Turso. Архив содержит исходники и миграцию пустой базы. Документы и реквизиты из работающего сайта в него не входят.

## 1. Создай базу и начальный пароль

Создай базу **libSQL** в Turso и получи URL базы и токен. Установи Node.js 24 и запусти в распакованной папке:

```bash
npm ci
```

Создай локальный файл `.env.local` по примеру `.env.example`. Заполни `TURSO_DATABASE_URL` и `TURSO_AUTH_TOKEN`. Примени схему один раз:

```bash
node --env-file=.env.local scripts/migrate.mjs
```

Для начального входа сгенерируй хеш пароля. Команды для Bash:

```bash
read -rs -p "Начальный пароль: " fulfillment_password
printf '%s' "$fulfillment_password" | npm run --silent password-hash
unset fulfillment_password
```

Скопируй выведенный хеш в `INITIAL_PASSWORD_HASH`. При первом входе приложение попросит задать постоянный пароль от 12 символов.

## 2. Задеплой на Vercel

1. Загрузи содержимое распакованной папки в **приватный** репозиторий GitHub.
2. Импортируй репозиторий в Vercel. Если потребуется выбрать шаблон, укажи **Express**. Команда сборки уже указана в `vercel.json`.
3. До деплоя добавь в **Settings → Environment Variables** три значения: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` и `INITIAL_PASSWORD_HASH`.
4. После первого входа заполни реквизиты ИП и добавь клиентов. Для пробной базы можно задать `DEMO_DATA=1`, чтобы создать вымышленные реквизиты.

Для восстановления пароля по почте дополнительно нужны `RESET_EMAIL`, `MAIL_KEY`, `MAIL_FROM` и `SITE_ORIGIN`, где `SITE_ORIGIN` — HTTPS-адрес этого экземпляра сайта. Отправка реализована через Resend, а обычный вход работает без этих переменных.

## Запуск в терминале

```bash
npm run build
node --env-file=.env.local scripts/start-vercel.mjs
```

Сайт откроется по адресу [http://127.0.0.1:4173](http://127.0.0.1:4173). Для самостоятельного запуска со встроенной локальной SQLite есть `npm run dev` после сборки и установки `INITIAL_PASSWORD_HASH` в окружении.

- [Express на Vercel](https://vercel.com/docs/frameworks/backend/express)
- [Быстрый старт Turso](https://docs.turso.tech/sdk/ts/quickstart)
