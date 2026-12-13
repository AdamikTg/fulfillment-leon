# Фулфилмент для Vercel

Сайт для выпуска счетов и актов с общей историей. Сервер работает на Express. Клиенты, настройки и готовые PDF хранятся в PostgreSQL.

## 1. Создай базу и начальный пароль

Создай базу PostgreSQL, например на бесплатном тарифе Neon. Установи Node.js 24 и запусти в папке проекта:

```bash
npm ci
```

Создай локальный файл `.env.local` по примеру `.env.example`. Заполни `DATABASE_URL` строкой подключения PostgreSQL. Чтобы применить схему вручную, запусти:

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

1. Импортируй репозиторий в Vercel с шаблоном **Express**. Команда сборки указана в `vercel.json`.
2. Подключи PostgreSQL через Vercel Marketplace или задай `DATABASE_URL` в **Settings → Environment Variables**. Сервер также принимает автоматически добавленную переменную `POSTGRES_URL`.
3. До деплоя задай `INITIAL_PASSWORD_HASH` для окружения Production. Сервер применит схему при первом обращении к API.
4. После первого входа смени временный пароль, заполни реквизиты ИП и добавь клиентов. Для отдельной пробной базы можно задать `DEMO_DATA=1`, чтобы создать вымышленные реквизиты.

Для восстановления пароля по почте дополнительно нужны `RESET_EMAIL`, `MAIL_KEY`, `MAIL_FROM` и `SITE_ORIGIN`, где `SITE_ORIGIN` — HTTPS-адрес этого экземпляра сайта. Отправка реализована через Resend, а обычный вход работает без этих переменных.

## Запуск в терминале

```bash
npm run build
node --env-file=.env.local scripts/start-vercel.mjs
```

Сайт откроется по адресу [http://127.0.0.1:4173](http://127.0.0.1:4173). Для самостоятельного запуска со встроенной локальной SQLite есть `npm run dev` после сборки и установки `INITIAL_PASSWORD_HASH` в окружении.

- [Express на Vercel](https://vercel.com/docs/frameworks/backend/express)
- [Neon в Vercel Marketplace](https://vercel.com/integrations/neon)
