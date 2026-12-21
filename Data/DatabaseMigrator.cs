using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dapper;
using Npgsql;

namespace CsharpBlazorBoilerplate.Data;

public sealed record Migration(string Version, string Name, string Checksum, string Sql);

/// <summary>
/// Аналог scripts/migrate.ts из react-tauri-boilerplate: db/migrations/NNNN_name.sql,
/// таблица schema_migrations с sha256-чексуммами, advisory lock, ожидание БД и применение при старте.
/// </summary>
public static class DatabaseMigrator
{
    private const long AdvisoryLockKey = 1749000001;
    private const int ConnectAttempts = 30;
    private static readonly TimeSpan ConnectDelay = TimeSpan.FromSeconds(2);

    private sealed class AppliedMigration
    {
        public string Version { get; set; } = "";
        public string Checksum { get; set; } = "";
    }

    public static async Task<IReadOnlyList<string>> MigrateAsync(
        string connectionString,
        string migrationsDirectory,
        CancellationToken cancellationToken = default)
    {
        var migrations = LoadMigrations(migrationsDirectory);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        await WaitForConnectionAsync(dataSource, cancellationToken);

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await connection.ExecuteAsync("SELECT pg_advisory_lock(@Key)", new { Key = AdvisoryLockKey });
        try
        {
            await connection.ExecuteAsync("""
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    checksum TEXT NOT NULL,
                    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """);

            var appliedRows = await connection.QueryAsync<AppliedMigration>(
                "SELECT version, checksum FROM schema_migrations ORDER BY version");
            var applied = appliedRows.ToDictionary(row => row.Version, row => row.Checksum, StringComparer.Ordinal);

            var pending = new List<Migration>();
            foreach (var migration in migrations)
            {
                if (!applied.TryGetValue(migration.Version, out var checksum))
                {
                    pending.Add(migration);
                }
                else if (checksum != migration.Checksum)
                {
                    throw new InvalidOperationException(
                        $"[migrate] миграция {migration.Version} изменена после применения; создайте новую миграцию вместо правки старой");
                }
            }

            var appliedVersions = new List<string>();
            foreach (var migration in pending)
            {
                await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
                await connection.ExecuteAsync(migration.Sql, transaction: transaction);
                await connection.ExecuteAsync(
                    "INSERT INTO schema_migrations (version, name, checksum) VALUES (@Version, @Name, @Checksum)",
                    new { migration.Version, migration.Name, migration.Checksum },
                    transaction);
                await transaction.CommitAsync(cancellationToken);
                appliedVersions.Add(migration.Version);
                Console.WriteLine($"[migrate] применена миграция {migration.Version}");
            }

            return appliedVersions;
        }
        finally
        {
            try
            {
                await connection.ExecuteAsync("SELECT pg_advisory_unlock(@Key)", new { Key = AdvisoryLockKey });
            }
            catch
            {
                // сломанное соединение отпускает session-lock само
            }
        }
    }

    /// <summary>Демо-данные: только если таблица notes пустая (вызывается в Development).</summary>
    public static async Task<int> SeedAsync(
        string connectionString,
        string seedFile,
        CancellationToken cancellationToken = default)
    {
        if (!File.Exists(seedFile))
        {
            return 0;
        }

        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var count = await connection.ExecuteScalarAsync<long>("SELECT count(*) FROM notes");
        if (count > 0)
        {
            return 0;
        }

        var sql = await File.ReadAllTextAsync(seedFile, cancellationToken);
        return await connection.ExecuteAsync(sql);
    }

    private static List<Migration> LoadMigrations(string directory)
    {
        if (!Directory.Exists(directory))
        {
            throw new DirectoryNotFoundException($"[migrate] каталог миграций не найден: {directory}");
        }

        var migrations = new List<Migration>();
        var numericPrefixes = new Dictionary<int, string>();
        foreach (var path in Directory.GetFiles(directory, "*.sql").OrderBy(file => file, StringComparer.Ordinal))
        {
            var fileName = Path.GetFileName(path);
            var version = fileName[..^".sql".Length];
            var match = Regex.Match(version, @"^(\d+)_([a-z0-9_-]+)$", RegexOptions.IgnoreCase);
            if (!match.Success)
            {
                throw new InvalidOperationException($"[migrate] имя миграции должно быть NNNN_name.sql: {fileName}");
            }

            var number = int.Parse(match.Groups[1].Value);
            if (numericPrefixes.TryGetValue(number, out var previous))
            {
                throw new InvalidOperationException(
                    $"[migrate] одинаковый номер миграции {number}: {previous} и {fileName}");
            }

            numericPrefixes[number] = fileName;
            var sql = File.ReadAllText(path);
            var checksum = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sql))).ToLowerInvariant();
            migrations.Add(new Migration(version, match.Groups[2].Value, checksum, sql));
        }

        return migrations;
    }

    private static async Task WaitForConnectionAsync(NpgsqlDataSource dataSource, CancellationToken cancellationToken)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
                await using var command = new NpgsqlCommand("SELECT 1", connection);
                await command.ExecuteScalarAsync(cancellationToken);
                return;
            }
            catch (Exception error) when (attempt < ConnectAttempts)
            {
                Console.Error.WriteLine(
                    $"[migrate] попытка {attempt}/{ConnectAttempts} подключиться не удалась: {error.Message}. Повтор через {ConnectDelay.TotalSeconds:0} с.");
                await Task.Delay(ConnectDelay, cancellationToken);
            }
        }
    }
}
