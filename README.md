# Календарь тендеров

Пилотный B2B-сервис контроля участия в закупках по 44-ФЗ и 223-ФЗ.

Разработка ведётся по согласованным документам:

- `../2026-12-17-tender-calendar-design.md`
- `../2026-12-17-tender-calendar-implementation-plan.md`

## Локальная разработка

1. Установите Node.js 24 и pnpm 11.25.0, затем выполните `pnpm install`.
2. Скопируйте `.env.example` в `.env` и заполните `AUTH_SECRET` и `ENCRYPTION_KEY` по инструкции в файле.
3. Запустите базы данных командой `docker compose up -d --wait`.
4. Примените миграции командой `pnpm exec drizzle-kit migrate`.
5. Запустите веб-приложение командой `pnpm dev`. Оно доступно по адресу `http://localhost:3000`.

`pnpm test` запускает модульные тесты. `pnpm test:integration` применяет миграции к отдельной базе PGlite в памяти. Для браузерных тестов установите Chromium командой `pnpm exec playwright install chromium`, затем выполните `pnpm test:e2e`.

## Вход в пилот

1. Зарегистрируйте OAuth-приложение Яндекс ID с правами `login:info` и `login:email` и задайте адрес возврата `<APP_URL>/api/auth/callback/yandex`. Заполните `YANDEX_CLIENT_ID` и `YANDEX_CLIENT_SECRET` в `.env`. За обратным прокси укажите публичный адрес сервиса в `APP_URL` и `AUTH_URL`. [Документация Яндекс ID](https://yandex.com/dev/id/doc/en/register-client)
2. Укажите в `.env` заранее согласованные `PILOT_SPECIALIST_EMAIL` и `PILOT_SPECIALIST_YANDEX_ID` (числовой идентификатор того же аккаунта Яндекса). Для названия компании на странице входа задайте `PILOT_ORGANIZATION_NAME`.
3. Выполните `pnpm exec tsx --env-file-if-exists=.env db/seed.ts`. Повторный запуск заполняет приглашение в старой незаполненной записи пилота и сохраняет уже привязанные значения.
