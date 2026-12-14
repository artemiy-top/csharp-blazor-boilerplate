#!/usr/bin/env bun

const compose = ['docker', 'compose'];

function runSync(command: string[]): number {
	return Bun.spawnSync(command, { stdout: 'inherit', stderr: 'inherit' }).exitCode ?? 1;
}

function checkSync(command: string[]): boolean {
	return Bun.spawnSync(command, { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
}

export function dockerAvailable(): boolean {
	return checkSync(['docker', 'info']);
}

export async function waitForDatabase(): Promise<boolean> {
	console.log('Жду PostgreSQL...');
	for (let attempt = 0; attempt < 40; attempt++) {
		if (checkSync([...compose, 'exec', '-T', 'db', 'pg_isready', '-U', 'app', '-d', 'app'])) {
			console.log('PostgreSQL готов.');
			return true;
		}
		await Bun.sleep(500);
	}
	console.warn('PostgreSQL не поднялся за 20 с.');
	return false;
}

export async function startDatabase(): Promise<boolean> {
	if (!dockerAvailable()) {
		console.warn('Docker недоступен — пропускаю подъём БД.');
		return false;
	}

	if (runSync([...compose, 'up', '-d', 'db']) !== 0) {
		console.warn('docker compose up db не удался — продолжаю без БД.');
		return false;
	}

	return waitForDatabase();
}

if (import.meta.main) {
	if (!(await startDatabase())) {
		process.exit(1);
	}
}