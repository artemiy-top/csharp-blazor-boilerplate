using System.Diagnostics;
using System.Runtime.InteropServices;
using CsharpBlazorBoilerplate.Data;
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
            await using var connection = new NpgsqlConnection(DatabaseUrl.ToConnectionString(connectionString));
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
}
