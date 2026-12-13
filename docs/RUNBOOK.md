# Запуск и эксплуатация: gateway

## Локально
```bash
npm start            # порт 3000
curl http://localhost:3000/health
```

## Настройки (переменные окружения)
AUTH_URL, CORE_URL — адреса сервисов; INTERNAL_KEY — ключ для служебных вызовов; STATIC_DIR — каталог со сборкой фронтенда (необязательно); PORT — порт (3000).

## Проверка перед PR
```bash
npm run lint && npm test
```

## Docker
```bash
docker build -t studybuddy-gateway .
docker run --rm -p 3000:3000 studybuddy-gateway
```
Контейнер сам проверяет `/health` (healthcheck в Dockerfile).
