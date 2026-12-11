# Phase 0 — Discovery Report

**Дата проверки:** 2026-12-11
**Рабочая папка:** `C:\Users\user\Desktop\Tgram\tiktok-content-farm`
**Режим:** read-only проверки внешних API и локального toolchain; без платных генераций, деплоя и публикаций.

## 1. Рабочее окружение

| Инструмент | Результат |
|---|---|
| Git | 2.56.0.windows.2 |
| Python | 3.15.0 |
| Node.js | 24.21.0 |
| npm | 11.19.0 |
| FFmpeg | 9.0-full_build-www.gyan.dev |
| FFprobe | 9.0-full_build-www.gyan.dev |
| Docker CLI | 29.10.1; Docker daemon не запущен |
| AWS CLI | Не обнаружен |
| gcloud | Не обнаружен |
| Terraform | Не обнаружен |

Дополнительные факты:

- `TRIKLZ_API_KEY` существует в окружении; его значение не читалось и не выводилось.
- DNS для `triklz27.ru` разрешается.
- Windows curl/PowerShell TLS-клиент завершал рукопожатие ошибкой Schannel.
- Node.js fetch смог выполнить HTTPS-запрос и получил реальный HTTP-ответ.
- HyperFrames CLI проверен через `npx`; обнаруженная версия в локальном запуске — 0.8.30, CLI сообщает, что доступно обновление до 0.8.158.
- `hyperframes doctor`: Node, FFmpeg, FFprobe, Chrome headless и Docker CLI найдены. Локально доступно около 1 GB RAM, Docker daemon не запущен. Для локального рендеринга ресурсы недостаточны; целевой рендеринг должен быть облачным.
- TTS/Whisper/MusicGen локально не установлены; production не должен зависеть от них.

## 2. triklz27 — подтверждённый блокер

Проверен `GET https://triklz27.ru/v1/models` с bearer token из переменной окружения. Ответ:

```json
{
  "error": {
    "message": "API key token allowance exhausted. Increase the key's limit in the dashboard, use another key, or create a new one.",
    "type": "insufficient_balance_error",
    "code": "api_key_token_limit_exceeded"
  }
}
```

Это означает, что сетевое соединение и endpoint доступны, но лимит токенов текущего ключа исчерпан. Каталог моделей и capabilities не получен. Не выполнялись generation-запросы.

**Необходимое действие владельца ключа:** увеличить token allowance в панели triklz27, использовать другой действующий ключ или создать новый. После этого повторить только `GET /v1/models`, затем провести дешёвые/минимальные проверки поддерживаемых API capabilities. Не передавать ключ в чат, Git или логи.

Публичная страница сервиса описывает OpenAI-compatible `/v1` endpoint для OpenAI-совместимых клиентов. Это не подтверждает наличие image/video generation у конкретного ключа или модели.

## 3. Видеодвижок и лицензии

### HyperFrames — основной кандидат

- Apache-2.0.
- CLI: `init`, `lint`, `check`, `validate`, `preview`, `render`, `cloud`, `lambda`, `cloudrun`, `benchmark`.
- Требует Node.js 22.19+ и FFmpeg.
- HTML/CSS/JavaScript и seekable animations преобразуются в MP4 через headless Chrome и FFmpeg.
- Подходит как основной renderer для AI-агента; не требует React.
- Встроенные облачные режимы существуют, но конкретные тарифы/условия HeyGen Cloud не были приняты как базовая экономика проекта.

### Remotion — необязательная альтернатива

Проверенная документация Remotion 5.0 указывает для организаций, которым требуется лицензия `Remotion for Automators`, $0.01 за успешный render и минимум $100/месяц. Индивидуальные пользователи и for-profit организации до трёх сотрудников могут соответствовать условиям Free License. Перед коммерческим production надо подтвердить собственную eligibility и активные условия лицензии.

Поэтому HyperFrames + FFmpeg выбран базовым вариантом; Remotion можно подключить отдельным renderer adapter после лицензирования/проверки eligibility.

## 4. Облачные кандидаты и публичная стоимость

### Supabase

- Pro начинается от $25/месяц; отдельный дополнительный проект — от $10/месяц.
- Free projects могут приостанавливаться после недели неактивности, поэтому Free не подходит как гарантированная 24/7 production основа.
- Supabase Queues основаны на `pgmq`, поддерживают visibility timeout, redelivery и архивирование.
- Supabase Cron запускает SQL/DB functions и HTTP/Edge Function jobs. Документация рекомендует не более 8 параллельных cron jobs и не более 10 минут на job.

### Cloudflare R2

- Free allowance: 10 GB-month, 1 млн Class A и 10 млн Class B операций в месяц; egress бесплатный.
- На дату проверки стандартное хранение — $0.015/GB-month. Cloudflare объявил цену $0.0185/GB-month для новых pay-as-you-go подписок с 2027-01-01. Egress остаётся бесплатным.
- Подходит для исходников, сцен, аудио и финальных MP4.

### Modal

- Starter: $0 платформенная плата и до $30/месяц compute credits согласно публичной pricing page; применимость/доступность credits надо подтвердить в аккаунте.
- Оплата compute по секундам. В актуальной таблице: T4 $0.000164/s, L4 $0.000222/s, A10 $0.000306/s; CPU и memory тарифицируются отдельно.
- Подходит для on-demand CPU/GPU workers, но реальный render workload необходимо benchmark-ить.

### Предварительная базовая инфраструктура

- Supabase Pro: от $25/месяц.
- Cloudflare R2: возможно $0 в пределах текущей free allowance.
- Modal: возможно покрытие первых CPU/GPU тестов Starter credits, затем usage-based.
- Cloudflare Pages: рассматривать как хостинг статической Admin UI; проверить лимиты перед production.
- AI image/video/TTS: стоимость неизвестна до выбора и тестирования конкретных моделей.

**Итого:** фиксированную базу предварительно можно оценивать от $25/месяц до AI API, дополнительных ресурсов и налогов. Стоимость 1 и 100 роликов пока не вычислима достоверно: отсутствуют доступные цены выбранных генеративных моделей и результаты benchmark. Не выдавать неподтверждённую сумму за бюджет.

## 5. Рекомендуемое решение

1. Supabase Pro — Auth, PostgreSQL, pgmq, Cron, Edge Functions.
2. Cloudflare R2 — S3-compatible media storage.
3. Modal — scale-to-zero CPU workers; GPU workers только по разрешённым задачам и бюджету.
4. HyperFrames + FFmpeg — первый renderer; Remotion не включать в обязательную зависимость.
5. React + Vite на Cloudflare Pages — Admin UI.
6. triklz27 — primary LLM gateway после восстановления token allowance и проверки моделей.
7. Image/video/TTS — отдельные provider adapters, выбор после benchmark.
8. TikTok official API — сначала draft/upload, Direct Post только после approval и необходимых scopes.

## 6. Открытые вопросы / блокеры

- [BLOCKER] Исчерпан token allowance triklz27; Model Discovery не завершён.
- [BLOCKER] Нет доступных подтверждённых image/video/TTS model IDs и pricing.
- [PENDING] Нет Supabase/Cloudflare/Modal project credentials; deploy не выполнялся.
- [PENDING] Нужно подтвердить доступный EU регион для каждого выбранного облачного продукта.
- [PENDING] TikTok developer app, OAuth scopes и Direct Post audit ещё не настроены.
- [PENDING] Remotion Free License eligibility требует подтверждения, если Remotion будет выбран.

## 7. Запреты, соблюдённые в Phase 0

- Не выполнялись платные генерации.
- Не изменялись сторонние проекты.
- Не читались и не выводились значения секретов.
- Не создавались TikTok-публикации.
- Не выполнялся cloud deployment.

## 8. Реализованный технический baseline

- Создан отдельный Git repository (без коммита и без remote).
- Добавлены `AGENTS.md`, `.env.example`, README, архитектура и ADR.
- Добавлены базовые domain contracts для ниш, задач, публикаций, capabilities и render spec.
- Реализован read-only `listTriklzModels()` в `packages/providers/src/triklz.ts`.
- Адаптер безопасно классифицирует наблюдавшийся HTTP 402 / `api_key_token_limit_exceeded`, не включает API key в ошибки и не отправляет generation-запросы.
- Mock-based tests: 4 passed, 0 failed.
- TypeScript source syntax checks: passed через Node.js 24 type stripping.
- Проверка `git diff --check`: passed.
- Попытка получить HyperFrames 0.8.158 через npm не завершилась в отведённом интерактивном окне; проект не закреплён на этой версии. В локальном CLI doctor был найден 0.8.30 и показано доступное обновление до 0.8.158.

Ни одна внешняя платная операция не запускалась.

## 9. Пересмотр на строгий бюджет $0 (2026-12-11)

Пользователь подтвердил, что нужны бесплатные варианты. Предыдущий ориентир Supabase Pro ($25/month) + Modal superseded; для текущей реализации он не применяется.

### Проверенные бесплатные квоты

| Сервис | Free allowance / limit | Роль / ограничение |
|---|---|---|
| Cloudflare Workers Free | 100,000 requests/day; 10 ms CPU per invocation | Только API, webhooks, auth gates, dispatch; не рендерить видео |
| Cloudflare Queues Free | 10,000 operations/day; 24 h retention | Маленькие task messages; нужен D1 task registry |
| Cloudflare D1 Free | 5 million row reads/day; 100,000 row writes/day | Метаданные/состояние задач; лимиты следует учитывать |
| Cloudflare R2 Free | 10 GB-month; 1 million Class A + 10 million Class B ops/month; free egress | Медиафайлы, MP4, изображения и звук |
| Cloudflare Workers AI | 10,000 Neurons/day on Workers Free | Модели только из бесплатной квоты; некоторые требуют paid billing |
| GitHub Actions Free | $12/month included compute for private repositories, примерно 2,000 стандартных Linux runner minutes по текущей цене | Пакетный CPU-render, без GPU/SLA; overage не использовать |
| Gemini API Free Tier | Free input/output tokens for eligible models; limited access and rate limits | Дополнительные текстовые задачи; контент free tier может использоваться для улучшения продуктов |
| Modal Starter | $30/month compute credits, $0 base fee | Не включать в baseline: beyond allowance начисляются usage charges; не является бесплатным видео API |
| Supabase Free | 500 MB DB, 1 GB file storage; may pause after 7 days low activity | Только прототип/альтернатива; не основа выбранной 24/7 архитектуры |

### AI media

- Подтверждена модель `@cf/black-forest-labs/flux-1-schnell` в Workers AI для Text-to-Image.
- Free allocation Workers AI составляет 10,000 Neurons/day; FLUX расходует Neurons в зависимости от тайлов/шагов. Точный дневной выход надо проверить бенчмарком.
- Gemini API free tier предоставляет бесплатные текстовые токены только для определённых моделей; free-tier prompts/responses могут использоваться для улучшения продуктов.
- Free tier image models are not generally available via Gemini pricing; Veo 3.1 generation is paid. Не закладывать бесплатный unlimited text-to-video.
- Для $0 MVP производить оригинальные видеосцены из still images, текстовой анимации, parallax, transitions и звуковых эффектов с правами на использование. Полноценная AI video motion generation — только при наличии конкретной бесплатной квоты или отдельного разрешения на расходы.

### Выбранная $0 архитектура

Cloudflare Workers Free + D1 + Queues + Cron + R2 + Pages; HyperFrames + FFmpeg; private GitHub Actions runners для batch rendering; Workers AI FLUX Schnell для тестовой image generation; Gemini free text / triklz only when a valid free allowance is available.

Не использовать автоматическое платное переключение. При исчерпании любой квоты задача ожидает следующего reset или ручного решения.

### Где хранится triklz API key

- В текущем Chat On Steroids command environment переменная `TRIKLZ_API_KEY` обнаружена как уже заданная; значение не читалось и не выводилось.
- В корне проекта создан локальный файл `.env` с пустым `TRIKLZ_API_KEY=`.
- `.env` подтверждённо исключён из Git через `.gitignore`.
- Вставлять новый/актуальный ключ нужно только в локальный `.env`, после `=`. Не отправлять ключ в чат и не добавлять в `.env.example`.
- Для deployed Cloudflare Worker использовать encrypted Worker Secret: `npx wrangler secret put TRIKLZ_API_KEY`, а не frontend, D1 или wrangler vars.
- Перенос того же ключа из process env в `.env` не меняет его баланс. API уже вернул `api_key_token_limit_exceeded`; нужно восстановить allowance или получить ключ с доступной квотой.

### Проверки после пересмотра

- D1 migration исполняется на локальном SQLite in-memory: 9 прикладных таблиц созданы.
- `npm run check`: passed.
- `npm test`: 4 passed, 0 failed.
- `.env` не отслеживается Git.
- Cloudflare deployment и GitHub Actions workflow ещё не развёрнуты; не считать их production-проверенными.
- На заполненных credentials выполнены только read-only проверки: Cloudflare token active; Workers Scripts list доступен (0 scripts); D1 API отказал HTTP 401, R2 API HTTP 403 — не хватает прав.
- Gemini API model list timed out; валидность ключа не подтверждена.
- triklz27 по-прежнему возвращает HTTP 402 `api_key_token_limit_exceeded`.

### Обновление credentials (после замены Cloudflare token)

- Cloudflare token `/user/tokens/verify`: HTTP 200, `active`.
- Cloudflare Workers list: HTTP 200; после проверки обнаружен 1 Worker.
- Cloudflare D1 list: HTTP 200; 0 database resources.
- Cloudflare Queues list: HTTP 200; 0 queue resources.
- Cloudflare R2 buckets: HTTP 403 / error code `10042` (`NotEntitled`). Нужно активировать R2 на аккаунте; повторная выдача токена сама по себе это не исправит.
- Пользователь сообщил следующие доступные ему triklz27 model IDs: `claude-fable-5`, `claude-fable-5-1`, `claude-fable-5-2`, `claude-haiku-4-5`, `claude-opus-4-6`, `claude-opus-4-7`, `claude-opus-4-8`, `claude-opus-5`, `claude-opus-5-5`, `claude-sonnet-4-6`, `claude-sonnet-5`. Каталог пока не подтверждён актуальным ответом `/v1/models` в этой сессии и считается user-provided configuration, не live-verified capability discovery.

### Cloudflare Worker vertical slice

- `cloudflare/src/index.ts`: `/health`, authenticated `POST /api/tasks`, authenticated `GET /api/tasks/:id`, queue consumer, scheduled outbox dispatcher.
- Первая разрешённая задача — только `system.ping`; генеративные task types намеренно отклоняются, пока не реализованы handlers и budget gates.
- D1 запись task + outbox выполняется batch; idempotency key защищает от повторного создания.
- Queue consumer реализует lease recovery, bounded attempts, active-lease retry и DLQ failure state.
- `cloudflare/wrangler.jsonc`: D1, Queues, cron trigger. D1 UUID пока placeholder; удалённые ресурсы не создавались.
- `.dev.vars` содержит только development token и исключён из Git; `.dev.vars.example` предназначен для шаблона.
- `npm run check`: passed; `npm test`: 18 passed, 0 failed; wrangler config parse passed; D1 SQLite migration passed.
- Настоящий `wrangler dev` пока не запускался: npm registry install зависал, локального Wrangler CLI нет. Production deploy не выполнялся.

## 10. Follow-up verification after the first playable video (2026-12-11)

### Updated provider discovery

- Read-only `GET https://triklz27.ru/v1/models` now returns HTTP 200 with 46 model IDs. This supersedes the earlier HTTP 402 result for the currently configured local key.
- The catalog advertises `deepseek-v4.1-flash-1017` with a relative multiplier of `0.19`, `qwen3.8-flash` with `0.7`, `claude-haiku-4-5` with `0.9`, and `claude-sonnet-4-6` with `3.0`.
- These are provider-reported relative multipliers, not USD prices. The catalog contains no explicit pricing field. No `/chat/completions` or other inference request was sent; the key's inference balance and final charge remain unverified.
- Implemented a bounded text Chat Completions adapter with a mandatory caller-supplied usage reservation, request/output limits, redacted errors, and no automatic retries. All adapter tests use mocked fetch; no live inference was called.
- Selected catalog capability metadata: DeepSeek Flash advertises text/image input, text output, tools, streaming, reasoning, and a 1,048,576-token context; Qwen Flash advertises text/image/video input and text output. This is advertised metadata, not a live inference benchmark.

### Workers AI and project budget

- Cloudflare Model Search confirmed `@cf/black-forest-labs/flux-1-schnell` as a text-to-image model. Its documented unit pricing depends on 512×512 tiles and diffusion steps; the project's 120-Neuron image reservation is intentionally padded, not a fixed per-image price.
- Added `cloudflare/src/ai-budget.ts` and migration `0002_ai_budget.sql`: UTC daily budget rows, idempotent per-request reservations, atomic D1 batch counter updates, and unknown-outcome reconciliation. The project cap is 2,500 reserved Neurons/day and generation remains disabled.
- Protected `GET /api/ai/budget` reports the D1 ledger. The migration was applied to the local Wrangler D1 database only; no remote D1 database has been created or modified.
- SQL was exercised against SQLite in-memory: concurrent-cap logic, duplicate idempotency, unknown outcomes, and settlement passed.

### Current validation and infrastructure blockers

- `npm run check`: passed.
- `npm test`: 39 passed, 0 failed.
- `npm run video:check`: passed with 0 errors, 0 warnings, and 16/16 contrast checks.
- `npx wrangler types --config cloudflare/wrangler.jsonc`: passed; D1, Queue, and Workers AI bindings generated.
- `npx wrangler deploy --dry-run --config cloudflare/wrangler.jsonc`: passed; dry-run only, no deployment.
- Local D1 migration `0002_ai_budget.sql`: applied successfully.
- A fresh read-only Cloudflare R2 API request still returns HTTP 403 / code `10042` (`Please enable R2 through the Cloudflare Dashboard`). Durable media storage cannot be completed until R2 is enabled on the account and a bucket is created.
- First HyperFrames output: `renders/demo-cat-secret-door.mp4`, H.264, 1080×1920, 30 fps, 10 seconds. It is a deterministic composition demo, not a generated AI asset.
- No real AI inference, remote migration, deployment, paid action, upload, or TikTok publication has been performed.

## 11. R2 activation and media upload API (2026-12-11)

- The user activated R2 in the Cloudflare Dashboard.
- Created remote bucket `tiktok-content-farm-media`.
- Smoke-tested a temporary object with remote R2 upload, download and delete; all three operations completed successfully and the probe was removed.
- Added `MEDIA_BUCKET` binding to `cloudflare/wrangler.jsonc`; `wrangler types` generated the `R2Bucket` binding.
- Added protected `GET /api/media/status` and `POST /api/media/upload` endpoints. Upload accepts JPEG, PNG, WebP, MP4, MPEG audio and M4A; max body size 10 MiB; rejects unknown MIME types; writes a private R2 object and a `media_assets` D1 row containing SHA-256 and metadata; retries with an existing idempotency key return the prior row; a D1 insert failure triggers best-effort R2 rollback.
- Media API upload behavior is covered by tests for auth, valid upload, MIME rejection, idempotency reuse and R2 rollback. No live Worker endpoint call was made because the Worker and remote D1 are not deployed/provisioned.
- `npm run check`: passed; `npm test`: 44 passed, 0 failed; `npm run video:check`: passed with 0 errors, 0 warnings, and 16/16 contrast checks; `wrangler deploy --dry-run`: passed and lists D1, Queue, R2 and Workers AI bindings; `git diff --check`: passed.
- Remaining blockers for cloud render: create remote D1 and Queues, replace placeholder D1 ID, deploy Worker, configure a GitHub repository remote and Actions secrets, then implement the dispatch/download/render/upload/metadata callback workflow. No GitHub workflow or production deployment has been run.
- Workers AI inference and TikTok publication remain disabled; no paid action was performed.

## 12. Concurrent media upload idempotency (2026-12-11)

- Closed a race in which two simultaneous requests with the same idempotency key could write the same R2 key and one failed D1 insert could delete the other request's object.
- Added migration `0003_media_upload_idempotency.sql`: nullable `media_assets.idempotency_key` plus a unique partial index, preserving legacy rows.
- Each upload attempt now writes to a unique R2 object key. D1's unique index selects exactly one metadata winner. If a concurrent insert loses, it deletes only its own R2 object and returns the winning asset; if no winner exists, it reports metadata persistence failure.
- Added a concurrent two-request regression test that verifies one 201 response, one reused 200 response, one surviving R2 object and one cleanup.
- Validation: `npm test` 45/45; `npm run check` passed; local D1 migration `0003` applied successfully; `git diff --check` passed.
- The migration was applied only to the local D1 database. Remote D1 is still not provisioned; no Worker deployment, AI inference or TikTok publication occurred.

## 13. FLUX image generation to R2 vertical slice (2026-12-11)

- Added authenticated `POST /api/ai/images` using the existing `@cf/black-forest-labs/flux-1-schnell` adapter. Request contract: JSON `{ "niche": "animals" | "girls", "prompt": "..." }` plus `Idempotency-Key` header.
- The endpoint remains fail-closed: `WORKERS_AI_ENABLED` must equal `true`, and both Workers AI and R2 bindings must exist. No setting was enabled in Wrangler; no live inference was called.
- Flow: check for a prior asset/reservation → read current UTC D1 budget → atomically reserve the padded 120-Neuron amount → call FLUX with 4 steps → settle the reservation as consumed → decode bounded PNG → store private R2 object → insert `media_assets` metadata with model/prompt/hash and namespaced idempotency key.
- Ambiguous provider outcomes retain quota as `unknown`; a repeated key with an existing reservation but no persisted asset returns HTTP 409 for manual reconciliation rather than triggering a second inference. A confirmed inference consumes quota even if later storage fails.
- The media upload endpoint now namespaces its keys as `upload:<key>` to avoid collisions with generated assets (`flux:<key>`).
- Added mock-based Worker tests for disabled-by-default behavior, successful FLUX-to-R2/D1 flow, and rejected budget reservation. No Workers AI request or real R2 write was performed by these tests.
- Validation: `npm test` 49/49; `npm run check` passed; `git diff --check` passed; Wrangler deploy dry-run passed with D1, Queue, R2 and Workers AI bindings.
- Remote D1 is not provisioned and its configured ID is still a placeholder. Before any live test: create/configure remote D1, apply migrations `0001`–`0003`, provision Queues, deploy the Worker with a secret admin token, verify the free allocation/budget, and only then separately authorize one live FLUX inference. TikTok publication remains out of scope.
