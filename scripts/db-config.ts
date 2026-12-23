export const defaultDatabaseUrl = 'postgres://postgres:12345@localhost:7777/postgres';

export const databaseUrl = Bun.env.DATABASE_URL ?? defaultDatabaseUrl;
