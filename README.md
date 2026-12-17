# Календарь тендеров

Пилотный B2B-сервис контроля участия в закупках по 44-ФЗ и 223-ФЗ.

Разработка ведётся по согласованным документам:

- `../2026-12-17-tender-calendar-design.md`
- `../2026-12-17-tender-calendar-implementation-plan.md`

## Локальная разработка

1. Установите Node.js 24 и pnpm 11.25.0, затем выполните `pnpm install`.
2. Скопируйте `.env.example` в `.env` и заполните `AUTH_SECRET` и `ENCRYPTION_KEY` по инструкции в файле.
3. Запустите базы данных командой `docker compose up -d --wait`.
4. Запустите веб-приложение командой `pnpm dev`. Оно доступно по адресу `http://localhost:3000`.

`pnpm test` запускает модульные тесты, `pnpm test:integration` запускает интеграционные тесты с отдельной базой из `TEST_DATABASE_URL`. Для браузерных тестов установите Chromium командой `pnpm exec playwright install chromium`, затем выполните `pnpm test:e2e`.
