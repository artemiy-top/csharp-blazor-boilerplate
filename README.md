# C# Blazor Boilerplate

Шаблон для C#/Blazor: .NET 10, Blazor Server (интерактивный счётчик), Kestrel и deploy-workflow для `sky-deploy` — тот же пайплайн, что и в Bun-версии.

## Быстрый старт

Через .NET SDK 10:

```bash
dotnet run
# http://localhost:5000
```

Или через Docker:

```bash
docker build -t blazor-bp .
docker run --rm -p 8080:8080 blazor-bp
# http://localhost:8080
```

## Health

`GET /healthz` возвращает статус приложения и PostgreSQL:

```json
{ "ok": true, "runtime": ".NET 10.0.x", "database": { "status": "unconfigured" } }
```

Если задан `DATABASE_URL` (например, шлюз создал PostgreSQL при `postgres: true`), статус станет `connected`.

## Деплой

Workflow `.github/workflows/deploy.yml` собирает Docker-образ и отправляет его в `sky-deploy`.

1. Добавьте секрет `DEPLOY_KEY` — ключ шлюза.
2. При необходимости переменную `DEPLOY_SERVER` (по умолчанию `https://deploy.sky-public.ru`).
3. Сделайте push в `master` или запустите `Deploy` вручную.

По умолчанию: порт `8080`, `postgres: false`, раннер — встроенный `ubuntu-latest` (self-hosted выбирается через input `runner`). Шлюз выдаёт домен `<repo>.sky-public.ru` и прокидывает `DATABASE_URL`, если PostgreSQL включён.

## Структура

```text
Program.cs                  Kestrel, /healthz, Razor Components
Components/
  App.razor                 HTML-оболочка
  Routes.razor              роутер
  Layout/MainLayout.razor   навигация и @Body
  Pages/Home.razor          страница на сервере
  Pages/Counter.razor       интерактивный компонент
Endpoints/HealthEndpoints.cs
Dockerfile                  production-образ
.github/workflows/          deploy.yml
```

## Требования

- Для локального запуска: .NET SDK 10
- Для деплоя: секрет `DEPLOY_KEY`; Docker не нужен локально — сборка идёт на раннере Actions