# C# Blazor Boilerplate

Шаблон для C#/Blazor: .NET 11, Blazor Server (интерактивный счётчик), Kestrel и deploy-workflow для `sky-deploy` — тот же пайплайн, что и в Bun-версии.

## Быстрый старт

Через Bun-скрипты (поднимут PostgreSQL в Docker и запустят приложение):

```bash
bun run dev          # Postgres в Docker (порт 5435) + dotnet run
```

Нужны: Docker запущенным, .NET SDK 11 и Bun (для dev-скриптов). `DATABASE_URL` на `dotnet run` прокидывается скриптом автоматически.

Через .NET SDK 11 без скриптов:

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

## Локальная БД

```bash
bun run db:up        # поднять/дождаться PostgreSQL из docker-compose.yml (порт 5435)
```

Подключение по умолчанию (`appsettings.Development.json`) — `Host=localhost;Port=7777;Database=postgres;Username=postgres;Password=12345`. Скрипты `bun run dev` и `bun run db:up` поднимают PostgreSQL из `docker-compose.yml` (порт 5435, `app/app`) и прокидывают `DATABASE_URL=postgres://app:app@localhost:5435/app` — он имеет приоритет над `appsettings`.

## Скрипты БД

```bash
bun run db:migrate                # применить новые миграции из db/migrations
bun run db:diff -- --dry-run      # показать разницу между БД и миграциями
bun run db:diff -- --name fix_notes  # создать миграцию с этой разницей
bun run db:dump                   # дамп DDL-схемы public в db/dump.sql
```

Скрипты берут строку подключения из `DATABASE_URL`; если переменная не задана, используется `postgres://postgres:12345@localhost:7777/postgres` — как в `appsettings.Development.json`. `db:dump` не переносит данные и исключает `schema_migrations`, поддерживает `--output <путь>` и `--stdout`.

## Конфигурация подключения к БД

В коде читается так (`Program.cs`):

```csharp
var url = builder.Configuration["DATABASE_URL"];               // прод: выдаёт шлюз
var cs = url is not null
    ? DatabaseUrl.ToConnectionString(url)                      // postgres://… → key=value
    : builder.Configuration.GetConnectionString("Postgres");   // локально / снаружи

builder.Services.AddSingleton(new NpgsqlDataSourceBuilder(cs).Build());
```

- **Прод**: шлюз при `postgres: true` прокидывает env `DATABASE_URL` вида `postgres://app:<пароль>@<uuid>:5432/app` (внутренний хост сети Coolify). Npgsql такой URL не понимает, поэтому `Data/DatabaseUrl.cs` конвертирует его в `Host=…;Port=…;Database=…;Username=…;Password=…`.
- **Локально**: `appsettings.Development.json` (подхватывается автоматически в `Development`):

  ```json
  { "ConnectionStrings": { "Postgres": "Host=localhost;Port=5435;Database=app;Username=app;Password=app" } }
  ```

- **Снаружи** (если подключаться к прод-базе по домену приложения, порт 5454, TLS):

  ```json
  { "ConnectionStrings": { "Postgres": "Host=mudrakov.sky-public.ru;Port=5454;Database=app;Username=app;Password=<из /v1/apps>;SSL Mode=VerifyFull" } }
  ```

`bun run dev` дополнительно прокидывает `DATABASE_URL=postgres://app:app@localhost:5435/app` — он имеет приоритет над `ConnectionStrings:Postgres`.

## Миграции

Как в `react-tauri-boilerplate`:

- Миграции — `db/migrations/NNNN_name.sql` (например `0001_init.sql`), применяются по порядку имён, только вперёд.
- Демо-данные — `db/seed.sql` (заливаются только в `Development`, если таблица `notes` пуста).
- Раннер — `Data/DatabaseMigrator.cs` (Npgsql + Dapper):
  - таблица `schema_migrations (version, name, checksum, applied_at)`;
  - sha256-чексумма миграции; изменённая уже применённая миграция — ошибка;
  - `pg_advisory_lock(1749000001)` — миграции не конфликтуют между репликами;
  - каждая миграция в транзакции;
  - ожидание БД до 30 × 2 с;
  - если подключения нет — сообщение `[migrate] DATABASE_URL не задан — миграции пропущены.`;
- Запуск — в `Program.cs` **до** `app.Run()`, то есть при старте контейнера (при каждом деплое). `db/**/*.sql` попадают в publish через `CsharpBlazorBoilerplate.csproj` (`Content CopyToPublishDirectory`), в Dockerfile ничего копировать не надо.
- Новая миграция: создайте `db/migrations/0002_название.sql` (`CREATE TABLE IF NOT EXISTS …`).

## Пример работы с БД (NpgsqlDataSource + Dapper)

```csharp
using Dapper;
using Npgsql;

public record Note(long Id, string Title, string Body);

public class NoteRepository(NpgsqlDataSource db)
{
    public async Task<IReadOnlyList<Note>> GetAllAsync(CancellationToken ct = default)
    {
        await using var conn = db.CreateConnection();          // закрытое; Dapper сам откроет
        return (await conn.QueryAsync<Note>(new CommandDefinition(
            "SELECT id, title, body FROM notes ORDER BY created_at DESC", cancellationToken: ct))).AsList();
    }

    public async Task<long> AddAsync(string title, string body, CancellationToken ct = default)
    {
        await using var conn = db.CreateConnection();
        return await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            "INSERT INTO notes (title, body) VALUES (@title, @body) RETURNING id",
            new { title, body }, cancellationToken: ct));
    }
}
```

Явный `OpenConnectionAsync` нужен только для транзакций или нескольких команд на одном соединении. Для snake_case-колонок в `Program.cs` можно включить `DefaultTypeMap.MatchNamesWithUnderscores = true;`.

## Health

`GET /healthz` возвращает статус приложения и PostgreSQL:

```json
{ "ok": true, "runtime": ".NET 11.0.x", "database": { "status": "unconfigured" } }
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
Program.cs                  Kestrel, конфиг БД, миграции, /healthz, Razor Components
appsettings.Development.json ConnectionStrings:Postgres для локальной БД
Data/DatabaseUrl.cs         DATABASE_URL (postgres://…) → key=value для Npgsql
Data/DatabaseMigrator.cs    раннер миграций (schema_migrations, advisory lock, checksums)
db/migrations/0001_init.sql пример миграции (таблица notes)
db/seed.sql                 демо-данные для Development
Components/
  App.razor                 HTML-оболочка
  Routes.razor              роутер
  Layout/MainLayout.razor   навигация и @Body
  Pages/Home.razor          страница на сервере
  Pages/Counter.razor       интерактивный компонент
Endpoints/HealthEndpoints.cs
scripts/dev.ts              Postgres в Docker + dotnet run
scripts/dev-db.ts           поднять/дождаться Postgres
docker-compose.yml          локальный PostgreSQL (порт 5435)
package.json                dev-скрипты (запускаются через Bun)
Dockerfile                  production-образ
.github/workflows/          deploy.yml
```

## Требования

- Для локального запуска: .NET SDK 11
- Для dev-скриптов: Bun и запущенный Docker
- Для деплоя: секрет `DEPLOY_KEY`; Docker не нужен локально — сборка идёт на раннере Actions