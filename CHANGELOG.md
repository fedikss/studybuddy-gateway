# Журнал изменений: gateway

## [2.1.0] — 2026-12-17
- Видеозвонки WebRTC: WebSocket-сигналинг /ws, временные учётные данные STUN/TURN (/api/rtc/config).
- Автообновление сессий через refresh-токены.
- CI/CD: базовый образ из зеркала public.ecr.aws, сборка без загрузки BuildKit.

## [2.0.0]
- Сервис выделен в отдельный репозиторий со своим CI/CD и Docker-образом.
- Git Flow: `main` (прод), `develop` (staging), `feature/*`, `release/*`, `hotfix/*`.
