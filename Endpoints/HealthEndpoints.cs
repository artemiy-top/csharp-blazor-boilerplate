using System.Diagnostics;
using System.Runtime.InteropServices;
using Npgsql;

namespace CsharpBlazorBoilerplate.Endpoints;

public static class HealthEndpoints
{
    private static readonly TimeSpan DatabaseTimeout = TimeSpan.FromSeconds(5);

    public static void MapHealthEndpoints(this WebApplication app)
    {
        app.MapGet("/healthz", async () =>
        {
            var databaseUrl = app.Configuration["DATABASE_URL"];
            var database = databaseUrl is null
                ? Task.FromResult<object>(new { status = "unconfigured" })
                : CheckDatabaseAsync(databaseUrl);
            var databaseStatus = await database;

            return Results.Json(new
            {
                ok = true,
                runtime = RuntimeInformation.FrameworkDescription,
                database = databaseStatus,
            });
        });
    }

    private static async Task<object> CheckDatabaseAsync(string connectionString)
    {
        using var timeout = new CancellationTokenSource(DatabaseTimeout);
        try
        {
            await using var connection = new NpgsqlConnection(ToConnectionString(connectionString));
            await connection.OpenAsync(timeout.Token);
            await using var command = connection.CreateCommand();
            command.CommandText = "SELECT version()";
            var version = await command.ExecuteScalarAsync(timeout.Token);
            var versionText = version?.ToString() ?? string.Empty;

            return new
            {
                status = "connected",
                version = versionText.Split(',')[0],
            };
        }
        catch (Exception exception)
        {
            return new { status = "error", message = exception.Message };
        }
    }

    private static string ToConnectionString(string databaseUrl)
    {
        if (!databaseUrl.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase)
            && !databaseUrl.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase))
        {
            return databaseUrl;
        }

        var uri = new Uri(databaseUrl);
        var userInfo = uri.UserInfo.Split(':');
        var builder = new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.Port > 0 ? uri.Port : 5432,
            Database = uri.AbsolutePath.TrimStart('/'),
        };

        if (userInfo.Length > 0 && userInfo[0].Length > 0)
        {
            builder.Username = userInfo[0];
        }

        if (userInfo.Length > 1)
        {
            builder.Password = userInfo[1];
        }

        return builder.ConnectionString;
    }
}