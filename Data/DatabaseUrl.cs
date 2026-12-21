using Npgsql;

namespace CsharpBlazorBoilerplate.Data;

/// <summary>Преобразует DATABASE_URL формата postgres://user:pass@host:port/db в key=value для Npgsql.</summary>
public static class DatabaseUrl
{
    public static string ToConnectionString(string url)
    {
        if (!url.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase)
            && !url.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase))
        {
            return url;
        }

        var uri = new Uri(url);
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
