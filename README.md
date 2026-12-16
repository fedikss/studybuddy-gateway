# studybuddy-gateway

Сервис StudyBuddy: **API-шлюз: единая точка входа, проверка токенов, маршрутизация**. Порт **3000**.

`/api/auth/register` и `/api/auth/login` оркестрируют auth и core (с откатом регистрации); остальные `/api/*` проверяются через auth и проксируются в core с заголовками личности. Ограничение частоты входа (429), агрегированный `/health`. Общий код сервисов скопирован в `shared/`.

## Запуск

```bash
npm run lint && npm test      # проверки
PORT=3000 npm start               # запуск (нужен Node.js 20+, зависимостей нет)
docker build -t studybuddy-gateway .   # образ
```

## Переменные окружения

| Переменная | Назначение |
|---|---|
| `PORT` | порт (по умолчанию 3000) |
| `AUTH_URL`, `CORE_URL` | адреса сервисов |
| `STUN_URLS` | STUN-серверы для WebRTC через запятую (по умолчанию публичный STUN Google) |
| `TURN_URL`, `TURN_SECRET` | TURN-сервер и общий секрет coturn (`use-auth-secret`); клиентам выдаются временные учётные данные |
| `INTERNAL_KEY` | ключ «сервис — сервис» (в production обязателен) |
| `STATIC_DIR` | папка со собранным фронтендом (необязательно) |

## Ветки (Git Flow)

| Ветка | Назначение |
|---|---|
| `main` | прод: только выпущенные версии (`release/*`, `hotfix/*`) |
| `develop` | интеграция готовых задач, источник для тестового сервера (образ `staging`) |
| `feature/*`, `sandbox/<роль>-<номер>` | задачи и личные ветки разработчиков (``sandbox/backend-1`, `sandbox/backend-2``) → PR в `develop` |
| `release/X.Y.Z` | подготовка релиза (версия, CHANGELOG), PR в `main`, затем `main` → `develop` |
| `hotfix/X.Y.Z` | срочное исправление прода: от `main`, PR в `main` и в `develop` |

```bash
git switch sandbox/backend-1
git fetch origin && git merge origin/develop   # подтянуть свежий develop
# ... работа, небольшие коммиты (Conventional Commits, ключ Jira в конце) ...
npm run lint && npm test
git push
```

Затем Pull Request `sandbox/backend-1` → `develop`: CI (линтер, тесты на Node 20 и 22 или сборка фронтенда, сборка Docker-образа) и «Политика веток» должны быть зелёными, нужен Approve другого участника. После слияния в `develop` «CD» публикует образ `ghcr.io/fedikss/studybuddy-gateway:staging`; после слияния `release/*` в `main` — `:latest`. Прямые коммиты и force-push в `main` и `develop` запрещены. Полный регламент и схема системы — в репозитории [studybuddy](https://github.com/fedikss/studybuddy) (`docs/GIT_FLOW.md`).

## Видеозвонки

WebSocket `/ws` — сигнальный канал WebRTC (комната занятия на двух участников). Первое сообщение `{type:"join", meetingId, token}`; токен проверяется в auth, участие в занятии — в core. `GET /api/rtc/config` отдаёт настройки ICE. Подробности: `docs/SECURITY.md` в репозитории `studybuddy`.
