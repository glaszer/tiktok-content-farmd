# Целевая архитектура

## Принятое направление

Самостоятельная облачная система. Постоянно доступен только лёгкий управляющий слой; генерация и рендеринг запускаются как on-demand jobs.

## Компоненты-кандидаты

| Слой | Компонент | Назначение |
|---|---|---|
| Admin UI | React + Vite, Cloudflare Pages | Панель управления и предпросмотр |
| API / webhooks | Cloudflare Workers Free | Лёгкие запросы, Telegram webhook, OAuth callbacks, dispatch |
| Auth + database | Cloudflare D1 | Пользователи, настройки, задачи, метаданные |
| Durable queue | Cloudflare Queues Free | Асинхронная доставка небольших task messages |
| Scheduler | Cloudflare Cron Triggers | Периодическое создание и dispatch задач |
| Object storage | Cloudflare R2 Free allowance | Изображения, исходники сцен, аудио и MP4 |
| Batch compute | GitHub Actions private runners | On-demand CPU jobs для HyperFrames/FFmpeg в пределах включённого compute allowance |
| Optional compute credits | Modal Starter | Не включать в $0 baseline; только по отдельному согласию и с hard spend limit |
| Composition | HyperFrames | HTML/CSS/JS композиции, preview и MP4 rendering |
| Post-processing | FFmpeg / FFprobe | Кодирование, аудио, проверка итоговых файлов |
| AI gateway | Cloudflare Workers AI Free quota | Текст/изображения только в пределах 10,000 Neurons/day и доступности модели |
| Secondary text | Gemini API Free Tier | Небольшие текстовые задачи; контент free tier может использоваться для улучшения продуктов |
| Optional AI gateway | triklz27 adapter | Использовать только если allowance действительно восстановлен; не считать ключ бесплатным |
| Other AI | Image/video/TTS provider adapters | Отключены в $0 режиме, если нет подтверждённой бесплатной квоты |
| Optional workflows | ComfyUI / Comfy API | Собственные генеративные workflows, если оправдано тестами |
| Publishing | TikTok Content Posting API | Draft upload и Direct Post после разрешения |

## Поток задачи

1. Worker/Cron или пользователь создаёт task и transactional outbox entry в D1.
2. Dispatcher публикует небольшое сообщение в Cloudflare Queues.
3. Queue consumer проверяет task idempotency, лимиты и текущий статус.
4. Для рендеринга он отправляет `repository_dispatch` в приватный GitHub repository.
5. GitHub Action получает только `task_id`, забирает входные материалы по короткоживущим ссылкам и выполняет HyperFrames/FFmpeg.
6. Готовый MP4 загружается в R2; D1 получает только метаданные и checksum.
7. Ошибки повторяются ограниченное число раз; неопределённые внешние side effects переводятся в отдельное состояние.

## 24/7 и масштабирование

- Cloudflare Workers/D1/Queues/R2/Pages обеспечивают лёгкий постоянно доступный control plane в бесплатных квотах.
- Workers Free имеет 100,000 requests/day и лимит 10 ms CPU на вызов; тяжёлый рендеринг там запрещён архитектурно.
- Queues Free включает 10,000 operations/day и retention 24 hours; сообщения нельзя использовать как хранилище медиа.
- D1 Free включает 5 million row reads/day и 100,000 row writes/day.
- R2 Free включает 10 GB-month, 1 million Class A ops/month, 10 million Class B ops/month и free egress.
- GitHub Actions private repository использует включённый compute allowance GitHub Free (публичная документация показывает $12/month credit, примерно 2,000 стандартных Linux runner minutes); не запускать сверх квоты.
- Control plane остаётся доступен, но пакетные GitHub jobs не являются low-latency или SLA-гарантированными.
- При полном нулевом бюджете GPU-видеогенерация не предполагается. Сначала генерировать still images и оживлять их через HyperFrames/FFmpeg.

## Ограничения MVP

- Сначала mock providers и детерминированное производство из подготовленных assets.
- Строгий $0 режим: no paid API calls, no over-quota usage, no GPU beyond explicit free quota.
- Если бесплатная квота заканчивается, задача ставится на паузу до следующего reset; никакого автоматического перехода на платный тариф.
- triklz27 не считается рабочим до успешного Model Discovery.
- Генерация image/video не приписывается текстовым моделям.
- TikTok publishing остаётся выключенным до OAuth, API scope и одобрения приложения.
- Удержание/досмотры не считаются гарантированно доступными через Display API; неизвестные метрики не заполняются нулями.

## Основные сущности

`users`, `settings`, `brand_profiles`, `niches`, `content_formats`, `characters`, `character_references`, `research_sources`, `trend_snapshots`, `ideas`, `idea_scores`, `scripts`, `storyboards`, `prompt_versions`, `media_assets`, `generation_jobs`, `generation_attempts`, `video_projects`, `video_scenes`, `video_renders`, `quality_checks`, `accounts`, `oauth_credentials`, `publishing_jobs`, `publication_events`, `analytics_snapshots`, `experiments`, `learning_insights`, `task_runs`, `task_events`, `budget_transactions`, `audit_logs`.
