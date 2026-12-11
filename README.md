# TikTok Content Farm

Самостоятельная облачная платформа для круглосуточного поиска идей, создания оригинальных вертикальных видео, контроля качества, подготовки публикаций и анализа результатов.

## Текущее состояние

- Проект изолирован от AiSlopia и других рабочих репозиториев.
- Phase 0 discovery: выполнена проверка доступных бесплатных тарифов; сводка: `docs/phase-0-report.md`.
- Режим бюджета: $0 recurring spend; использовать бесплатные квоты и fail-closed лимиты.
- Основная облачная основа: Cloudflare Workers Free + D1 + Queues + R2 + Pages.
- Облачный рендеринг: пакетные GitHub Actions в пределах бесплатного compute allowance.
- Основной видеодвижок: HyperFrames + FFmpeg.
- Базовый image generation кандидат: Cloudflare Workers AI / FLUX.1 Schnell в рамках дневной free quota.
- Cloudflare control plane: Worker API + D1 task registry/outbox + Queues consumer + Cron dispatcher.
- Последний read-only `GET /v1/models` triklz27 вернул HTTP 200 и 46 моделей; фактическая генерация и USD-тарифы пока не проверялись.
- `@tcf/providers/triklz` включает read-only model discovery и fail-closed Chat Completions adapter; inference выключен, адаптер проверяется только mock-тестами.
- Cloudflare Worker control plane включает защищённые `/api/ai/status`, `/api/ai/budget` и `POST /api/ai/images`; FLUX generation выключена по умолчанию и требует явного включения Worker setting.
- D1 migration `0002_ai_budget.sql` добавляет дневной ledger и идемпотентные резервы; миграции применены только к локальной D1.
- Первый playable MP4 demo создан локально: 1080×1920, 30 fps, 10 секунд; HyperFrames strict check прошёл.
- Создан удалённый R2 bucket `tiktok-content-farm-media`; проверены upload, download и delete временного объекта.
- Worker получил binding `MEDIA_BUCKET`; защищённый `/api/media/status` показывает конфигурацию.
- Добавлен защищённый `POST /api/media/upload`: ограничение 10 MiB, allowlist MIME, SHA-256, приватный R2 object и запись метаданных в `media_assets`. Миграция `0003_media_upload_idempotency.sql` добавляет уникальный D1 idempotency key; параллельные запросы пишут в разные R2 object keys, а проигравший удаляет только собственный объект и возвращает победившую запись.
- Добавлен защищённый `POST /api/ai/images`: FLUX.1 Schnell → атомарный D1 budget reservation → consume/unknown settlement → приватный PNG в R2 → `media_assets` metadata. Повторный idempotency key не запускает повторную генерацию; неоднозначный результат требует ручной сверки. Endpoint fail-closed и не работает, пока `WORKERS_AI_ENABLED` не включён явно.
- Добавлен защищённый `POST /api/media/register-render`: проверяет существующий приватный MP4 в R2, MIME, размер до 512 MiB и идемпотентно регистрирует asset в D1. Он позволяет рендер-агенту загружать большие файлы напрямую в R2, не проходя через Worker upload limit 10 MiB.
- Добавлен ручной GitHub Actions workflow `.github/workflows/render-demo.yml`: HyperFrames strict check → один low-memory MP4 render → прямой R2 upload через Wrangler → D1 registration. Workflow не публикует в TikTok и не запускается автоматически; для запуска нужны четыре repository secrets.
- Последняя проверка: `npm run check`, `npm test` (53 теста), HyperFrames strict check, Wrangler deploy dry-run и `git diff --check` прошли. Локальная D1 migration `0003` применена; remote D1 ещё не создана.
- R2 доступен, но production deployment, AI inference и публикация TikTok не выполнялись.
- Платные генерации, публикации TikTok и production deployment не выполнялись.

## Основные направления

1. `girls` — оригинальные видео с вымышленными совершеннолетними персонажами.
2. `animals` — оригинальные видео с животными.

Ниши, персонажи, бюджеты и аналитика должны оставаться раздельными.

## Принципы

- Control Plane постоянно доступен; CPU/GPU workers запускаются по требованию.
- Cloudflare D1 — источник истины для состояния задач и публикаций.
- Видео и большие медиафайлы хранятся в объектном хранилище, не в БД.
- Все внешние AI-провайдеры подключаются через адаптеры.
- Неизвестная стоимость не трактуется как нулевая.
- Неопределённый статус TikTok-публикации блокирует повторную отправку.
- Реальная публикация требует отдельного одобрения владельца аккаунта.

## Структура

```text
apps/                 # административное приложение и API-клиенты
packages/contracts/   # общие типы и контракты
  cloudflare/           # Workers, D1 migrations, Queues, Pages config
  supabase/             # необязательный альтернативный prototype; не часть $0 default stack
workers/              # облачные workers и контейнеры
docs/                 # архитектура, discovery, ADR, runbooks
infra/                # инфраструктурные шаблоны и deploy notes
```

## Локальные требования для разработки

- Node.js >= 22.19
- npm >= 10
- Git
- FFmpeg / FFprobe 7+ (локально уже обнаружен FFmpeg 9)

Не требуется держать локальный компьютер включённым для production. Локальная среда нужна только для разработки и тестов.

## Начало работы

1. `npm install` — установить pinned Wrangler CLI и типы Worker.
2. Локальный ключ разработчика хранить в корневом `.env` (Git игнорирует этот файл).
3. Локальный Worker admin token находится в `.dev.vars`; заменить его перед открытием локального сервера на доступную извне сеть.
4. `npm run check` и `npm test` — проверить код.
5. `npm run d1:local` — применить D1 migration к локальной базе.
6. `npm run dev` — запустить локальный Worker.
7. Не запускать `npm run deploy`, пока не подготовлены Cloudflare ресурсы и не подтверждён production scope.

## Документы

- `docs/phase-0-report.md` — проверенное состояние окружения, интеграций и ограничений.
- `docs/secrets.md` — точное место локального ключа и безопасный способ хранения в Cloudflare.
- `docs/architecture.md` — целевая архитектура.
- `docs/adr/` — принятые архитектурные решения.
- `AGENTS.md` — обязательные правила для coding agents.

## Статус разработки

Сейчас: free-tier architecture и проектный фундамент. Нулевой бюджет ограничивает объём генерации и не даёт SLA.
