#!/usr/bin/env bun

import { startDatabase } from './dev-db';

// Совпадает с docker-compose.yml (порт 5435, пользователь app, база app).
const localDatabaseUrl = 'postgres://app:app@localhost:5435/app';

function fail(message: string): never {
	console.error(`Ошибка: ${message}`);
	process.exit(1);
}

function hasDotnet(): boolean {
	try {
		return Bun.spawnSync(['dotnet', '--version'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
	} catch {
		return false;
	}
}

if (!hasDotnet()) {
	fail('dotnet SDK не найден. Установи .NET SDK 11 или запусти приложение через Docker.');
}

await startDatabase();

const server = Bun.spawn(['dotnet', 'run'], {
	env: {
		...process.env,
		DATABASE_URL: localDatabaseUrl,
	},
	stdin: 'inherit',
	stdout: 'inherit',
	stderr: 'inherit',
});

const shutdown = () => {
	server.kill();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const exitCode = (await server.exited) ?? 0;
process.off('SIGINT', shutdown);
process.off('SIGTERM', shutdown);
process.exit(exitCode);