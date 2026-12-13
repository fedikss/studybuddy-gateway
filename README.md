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
| `INTERNAL_KEY` | ключ «сервис — сервис» (в production обязателен) |
| `STATIC_DIR` | папка со собранным фронтендом (необязательно) |

## Ветки и слияние в прод

Репозиторий — отдельный проект. `main` — прод. Работаем только в личных ветках `sandbox/<роль>-<номер>`:

- `sandbox/backend-1`, `sandbox/backend-2` — личные ветки двух бэкенд-разработчиков.

```bash
git switch sandbox/backend-1
git fetch origin && git merge origin/main     # подтянуть свежий main
# ... работа, небольшие коммиты (Conventional Commits, ключ Jira в конце) ...
npm run lint && npm test
git push
```

Затем Pull Request **`sandbox/<роль>-<номер>` → `main`**. Проверки CI и «Политика веток» должны быть зелёными, нужен Approve другого участника. После слияния «CD (прод)» публикует образ `ghcr.io/fedikss/studybuddy-gateway`. Прямые коммиты и force-push в `main` запрещены. Общая схема системы — в репозитории [studybuddy](https://github.com/fedikss/studybuddy).
