import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { SQL } from 'bun';
import { databaseUrl } from './db-config';

const migrationsDir = new URL('../db/migrations/', import.meta.url);
const connectAttempts = 30;
const connectDelayMs = 2000;
// Fixed advisory lock key for migrations. All app instances share it.
const lockKey = 1749000001;

export type Migration = {
	version: string;
	name: string;
	checksum: string;
	sql: string;
};

export async function loadMigrations(): Promise<Migration[]> {
	const entries = await readdir(migrationsDir, { withFileTypes: true });
	const fileNames = entries
		.filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
		.map((entry) => entry.name)
		.sort();

	const migrations: Migration[] = [];
	const numericPrefixes = new Map<number, string>();
	for (const fileName of fileNames) {
		const version = fileName.slice(0, -'.sql'.length);
		const match = /^(\d+)_([a-z0-9_-]+)$/i.exec(version);
		if (match === null) {
			throw new Error(`[migrate] имя миграции должно быть NNNN_name.sql: ${fileName}`);
		}
		const numericPrefix = Number.parseInt(match[1], 10);
		const duplicate = numericPrefixes.get(numericPrefix);
		if (duplicate !== undefined) {
			throw new Error(
				`[migrate] одинаковый номер миграции ${numericPrefix}: ${duplicate} и ${fileName}`,
			);
		}
		numericPrefixes.set(numericPrefix, fileName);

		const sql = await Bun.file(new URL(fileName, migrationsDir)).text();
		migrations.push({
			version,
			name: match[2],
			checksum: createHash('sha256').update(sql).digest('hex'),
			sql,
		});
	}
	return migrations;
}

export async function waitForConnection(database: SQL): Promise<void> {
	let lastError: unknown = null;
	for (let attempt = 1; attempt <= connectAttempts; attempt++) {
		try {
			await database.unsafe('SELECT 1');
			return;
		} catch (error) {
			lastError = error;
			if (attempt < connectAttempts) {
				console.warn(
					`[migrate] попытка ${attempt}/${connectAttempts} подключиться не удалась: ${
						error instanceof Error ? error.message : String(error)
					}. Повтор через ${connectDelayMs / 1000} с.`,
				);
				await Bun.sleep(connectDelayMs);
			}
		}
	}
	throw lastError instanceof Error ? lastError : new Error('[migrate] не удалось подключиться к БД');
}

export async function migrateDatabase(databaseUrl: string): Promise<string[]> {
	const migrations = await loadMigrations();
	const database = new SQL(databaseUrl);

	try {
		await waitForConnection(database);
		const reserved = await database.reserve();

		try {
			await reserved.unsafe(`SELECT pg_advisory_lock(${lockKey})`);
			await reserved.unsafe(`
				CREATE TABLE IF NOT EXISTS schema_migrations (
					version TEXT PRIMARY KEY,
					name TEXT NOT NULL,
					checksum TEXT NOT NULL,
					applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
				)
			`);

			const appliedRows = (await reserved.unsafe(
				'SELECT version, checksum FROM schema_migrations ORDER BY version',
			)) as Array<{ version: string; checksum: string }>;
			const applied = new Map(appliedRows.map((row) => [row.version, row.checksum]));

			const pending: Migration[] = [];
			for (const migration of migrations) {
				const checksum = applied.get(migration.version);
				if (checksum === undefined) {
					pending.push(migration);
					continue;
				}
				if (checksum !== migration.checksum) {
					throw new Error(
						`[migrate] миграция ${migration.version} изменена после применения; создайте новую миграцию вместо правки старой`,
					);
				}
			}

			const appliedVersions: string[] = [];
			for (const migration of pending) {
				await reserved.begin(async (transaction) => {
					await transaction.unsafe(migration.sql);
					await transaction`
						INSERT INTO schema_migrations (version, name, checksum)
						VALUES (${migration.version}, ${migration.name}, ${migration.checksum})
					`;
				});
				appliedVersions.push(migration.version);
				console.log(`[migrate] применена миграция ${migration.version}`);
			}

			return appliedVersions;
		} finally {
			try {
				await reserved.unsafe(`SELECT pg_advisory_unlock(${lockKey})`);
			} catch {
				// A broken connection releases the session lock automatically.
			}
			reserved.release();
		}
	} finally {
		await database.close();
	}
}

if (import.meta.main) {
	try {
		const applied = await migrateDatabase(databaseUrl);
		if (applied.length === 0) {
			console.log('[migrate] новых миграций нет.');
		} else {
			console.log(`[migrate] применено миграций: ${applied.length}.`);
		}
	} catch (error) {
		console.error(
			`[migrate] ошибка: ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
