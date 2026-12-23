# Развёртывание на Linux с systemd

Это шаблоны, не выполненный деплой. Домен tenders.example.com необходимо заменить. Нужны Node 24 (в units /usr/bin/node), pnpm 11.25.0, PostgreSQL 18 и Nginx с TLS. Проверьте фактический путь Node. Web и worker — отдельные процессы. Redis не используется.

## Подготовка релиза

Получите feat/tender-calendar-mvp с GitHub в отдельный каталог релиза. Не обновляйте работающий каталог на месте. Для сборки нужны все зависимости:

    pnpm install --frozen-lockfile
    pnpm release:gate
    pnpm exec drizzle-kit migrate
    pnpm exec tsx --env-file-if-exists=.env db/seed.ts

Миграции выполнять один раз после резервной копии, отдельной maintenance-ролью. Seed — только для первоначальной настройки, с заранее проверенными ID и email приглашения. Секреты для этих команд передаются через защищённое окружение; drizzle-kit находится в devDependencies. До сборки и seed задайте требуемую конфигурацию. Тесты gate используют изолированные fixtures; на build-хосте требуется Chromium. pnpm build уже входит в gate.

После сборки и миграций установите production-зависимости в отдельной копии артефакта (package.json, pnpm-lock.yaml, .next, public если существует, next.config.ts, worker, jobs, db, domain, integrations, lib):

    pnpm install --prod --frozen-lockfile

tsx — runtime dependency, поэтому worker работает без devDependencies. Не запускайте production install/prune в каталоге работающего релиза. Node выполняет worker через --import tsx; сборка worker в JS не требуется.

## Учётная запись, пути и окружение

Создайте системного пользователя и группу tender-calendar без интерактивного входа. Путь /opt/tender-calendar/current должен указывать на подготовленный релиз. Исходники и node_modules доступны сервису для чтения, не для изменения. Web имеет право записи в .next; предоставьте владельцу tender-calendar эту директорию. Worker пишет временный кэш tsx в отдельный /tmp службы.

Скопируйте .env.example в /etc/tender-calendar/tender-calendar.env, заполните значения, установите root:root и режим 0600. Systemd читает файл до понижения привилегий. Не кладите файл в Git. Формат — KEY=value без export и без shell-подстановок. APP_URL и AUTH_URL = https://ваш-домен. AUTH_SECRET и ENCRYPTION_KEY разные; ключ шифрования — 32 случайных байта в Base64. В runtime оставляйте только используемые параметры, без тестовых/probe ключей. Проверьте права на БД, резервные копии и её сетевую изоляцию.

Callback входа: /api/auth/callback/yandex. Диск — отдельное OAuth-приложение и /api/integrations/yandex/callback. ID и email специалиста задаются до первого seed. Не подменяйте существующее приглашение повторным seed.

## Установка конфигов (выполнить позже на сервере)

Скопируйте deploy/systemd/*.service в /etc/systemd/system/. Замените домен в обоих nginx-файлах. Скопируйте proxy snippet в /etc/nginx/snippets/tender-calendar-proxy.conf, основной конфиг — в активный каталог http-конфигурации вашей установки Nginx. Сначала получите сертификат для реального домена: пример ожидает /etc/letsencrypt/live/ДОМЕН/. Конфиг TLS не включать до появления файлов сертификата. Не включайте сайт дважды через sites-enabled и conf.d.

    systemd-analyze verify /etc/systemd/system/tender-calendar-web.service /etc/systemd/system/tender-calendar-worker.service
    nginx -t
    systemctl daemon-reload
    systemctl enable --now tender-calendar-web tender-calendar-worker
    systemctl reload nginx

Порт 3000 слушает только loopback. Не открывайте PostgreSQL и 3000 в интернет. Конфиг рассчитан на прямой вход в Nginx, без CDN/LB; при их добавлении настройте доверенные адреса real_ip отдельно. Прокси заменяет переданные клиентом forwarding-заголовки. Логи доступа не содержат query, Cookie или Authorization; callback отключает также error_log. Проверьте настройки внешнего APM. /api/health ограничен по IP; при ограниченном доступе замените публичный probe на allow/deny для ваших систем мониторинга. Для проксирования используется отключение buffering, чтобы поддержать потоковые ответы Next.

## Проверка и обновления

    systemctl status tender-calendar-web tender-calendar-worker
    journalctl -u tender-calendar-web -u tender-calendar-worker --since '10 minutes ago'
    curl -i https://ВАШ-ДОМЕН/api/health

Проверьте вход, Диск, CSV и доставку в настроенные каналы. Worker heartbeat обновляется по расписанию: после запуска возможен 503 до завершённого цикла. Health — readiness, не причина автоматически перезапускать web при остановленном worker. Проверьте восстановление резервной копии. При обновлении остановите обе службы перед переключением current; после миграций проверьте совместимость отката. Миграции назад автоматически не выполняйте.

Запуск служб и nginx -t/systemd-analyze verify необходимо подтвердить на целевой Linux-среде. На Windows наличие шаблонов и прохождение тестов не заменяют эту проверку. Production/live ЕИС остаётся NO-GO до условий docs/runbook.md. Реального ЕИС-адаптера нет. Известная ошибка потока Next из предыдущего dev-прогона требует проверки в staging.

## Локальная проверка 23.12.2026

131 unit и 115 integration прошли; ESLint и production build (с TypeScript-проверкой) успешны. В отдельной копии установлены только production dependencies с --frozen-lockfile --ignore-scripts, без vitest/typescript, и успешно импортирована вся цепочка модулей worker. На Windows для этой проверки использован известный fallback os.userInfo из runbook; код приложения им не изменялся. Worker с рабочей БД не запускался. E2E, nginx -t и systemd-analyze verify в этом запуске не выполнялись: Linux/Nginx здесь отсутствуют.

Перед получением нового релиза на сервере нужно закоммитить и отправить эти локальные изменения в GitHub. В ходе подготовки серверы не настраивались и службы не запускались.
