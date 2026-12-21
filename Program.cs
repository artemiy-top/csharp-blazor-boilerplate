using CsharpBlazorBoilerplate.Components;
using CsharpBlazorBoilerplate.Data;
using CsharpBlazorBoilerplate.Endpoints;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);

// Прод: шлюз прокидывает DATABASE_URL (postgres://user:pass@host:port/db).
// Локально: appsettings.Development.json → ConnectionStrings:Postgres.
var url = builder.Configuration["DATABASE_URL"];
var connectionString = url is not null
    ? DatabaseUrl.ToConnectionString(url)
    : builder.Configuration.GetConnectionString("Postgres");

if (connectionString is not null)
{
    builder.Services.AddSingleton(new NpgsqlDataSourceBuilder(connectionString).Build());
}

builder.Services.AddRazorComponents()
    .AddInteractiveServerComponents();

var app = builder.Build();

// Миграции применяются при старте контейнера (как bun scripts/migrate.ts в react-tauri-boilerplate).
if (connectionString is not null)
{
    var migrationsDirectory = Path.Combine(AppContext.BaseDirectory, "db", "migrations");
    await DatabaseMigrator.MigrateAsync(connectionString, migrationsDirectory);
    if (app.Environment.IsDevelopment())
    {
        var seedFile = Path.Combine(AppContext.BaseDirectory, "db", "seed.sql");
        await DatabaseMigrator.SeedAsync(connectionString, seedFile);
    }
}
else
{
    Console.WriteLine("[migrate] DATABASE_URL не задан — миграции пропущены.");
}

app.UseStaticFiles();
app.UseAntiforgery();
app.MapHealthEndpoints();
app.MapRazorComponents<App>()
    .AddInteractiveServerRenderMode();

app.Run();
