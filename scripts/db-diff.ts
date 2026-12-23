import { randomBytes } from 'node:crypto';
import { SQL } from 'bun';
import { loadMigrations, waitForConnection, type Migration } from './migrate';
import { databaseUrl } from './db-config';
import {
	columnDefinition,
	liveSchema,
	quoteIdent,
	quoteLiteral,
	readSchema,
	type SchemaModel,
} from './db-schema';

function buildDiff(
	live: SchemaModel,
	target: SchemaModel,
): { statements: string[]; warnings: string[] } {
	const statements: string[] = [];
	const warnings: string[] = [];

	// 1. Удаляем лишние/изменившиеся constraints, индексы и колонки из существующих таблиц.
	for (const [tableName, liveTable] of live) {
		const targetTable = target.get(tableName);
		if (targetTable === undefined) {
			continue;
		}

		for (const [name, liveConstraint] of liveTable.constraints) {
			const targetConstraint = targetTable.constraints.get(name);
			if (
				targetConstraint === undefined ||
				targetConstraint.definition !== liveConstraint.definition
			) {
				statements.push(
					`ALTER TABLE ${quoteIdent(tableName)} DROP CONSTRAINT IF EXISTS ${quoteIdent(name)};`,
				);
			}
		}

		for (const [name, liveIndex] of liveTable.indexes) {
			const targetIndex = targetTable.indexes.get(name);
			if (targetIndex === undefined || targetIndex.definition !== liveIndex.definition) {
				statements.push(`DROP INDEX IF EXISTS ${quoteIdent(name)};`);
			}
		}

		for (const [name] of liveTable.columns) {
			if (!targetTable.columns.has(name)) {
				warnings.push(`DROP COLUMN ${tableName}.${name}: данные колонки будут удалены`);
				statements.push(
					`ALTER TABLE ${quoteIdent(tableName)} DROP COLUMN IF EXISTS ${quoteIdent(name)};`,
				);
			}
		}
	}

	// 2. Создаём новые таблицы и изменяем существующие.
	for (const [tableName, targetTable] of target) {
		const liveTable = live.get(tableName);
		if (liveTable === undefined) {
			const columns = [...targetTable.columns.values()].map(
				(column) => `\t${columnDefinition(column)}`,
			);
			statements.push(
				`CREATE TABLE IF NOT EXISTS ${quoteIdent(tableName)} (\n${columns.join(',\n')}\n);`,
			);
			continue;
		}

		for (const [name, targetColumn] of targetTable.columns) {
			const liveColumn = liveTable.columns.get(name);
			if (liveColumn === undefined) {
				statements.push(
					`ALTER TABLE ${quoteIdent(tableName)} ADD COLUMN IF NOT EXISTS ${columnDefinition(targetColumn)};`,
				);
				if (
					!targetColumn.nullable &&
					targetColumn.defaultExpr === null &&
					targetColumn.identity === '' &&
					targetColumn.generated === ''
				) {
					warnings.push(
						`ADD COLUMN ${tableName}.${name} NOT NULL без DEFAULT упадёт на непустой таблице`,
					);
				}
				continue;
			}

			if (
				liveColumn.generated !== targetColumn.generated ||
				(targetColumn.generated === 's' &&
					liveColumn.defaultExpr !== targetColumn.defaultExpr)
			) {
				warnings.push(
					`колонка ${tableName}.${name}: изменение GENERATED-колонки не поддерживается автоматически`,
				);
				continue;
			}

			const columnRef = `ALTER TABLE ${quoteIdent(tableName)} ALTER COLUMN ${quoteIdent(name)}`;

			if (liveColumn.type !== targetColumn.type) {
				statements.push(`${columnRef} TYPE ${targetColumn.type};`);
				warnings.push(
					`колонка ${tableName}.${name}: смена типа ${liveColumn.type} → ${targetColumn.type} может потребовать USING`,
				);
			}

			if (liveColumn.identity !== targetColumn.identity) {
				if (targetColumn.identity === '') {
					statements.push(`${columnRef} DROP IDENTITY IF EXISTS;`);
				} else if (liveColumn.identity === '') {
					const mode = targetColumn.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT';
					statements.push(`${columnRef} ADD GENERATED ${mode} AS IDENTITY;`);
				} else {
					const mode = targetColumn.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT';
					statements.push(`${columnRef} SET GENERATED ${mode};`);
				}
			}

			if (
				targetColumn.identity === '' &&
				liveColumn.identity === '' &&
				liveColumn.defaultExpr !== targetColumn.defaultExpr
			) {
				statements.push(
					targetColumn.defaultExpr === null
						? `${columnRef} DROP DEFAULT;`
						: `${columnRef} SET DEFAULT ${targetColumn.defaultExpr};`,
				);
			}

			if (liveColumn.nullable !== targetColumn.nullable) {
				if (targetColumn.nullable) {
					statements.push(`${columnRef} DROP NOT NULL;`);
				} else {
					statements.push(`${columnRef} SET NOT NULL;`);
					warnings.push(
						`колонка ${tableName}.${name}: SET NOT NULL упадёт, если в таблице есть NULL`,
					);
				}
			}
		}
	}

	// 3. Добавляем недостающие/изменившиеся constraints.
	for (const [tableName, targetTable] of target) {
		const liveTable = live.get(tableName);
		for (const [name, targetConstraint] of targetTable.constraints) {
			const liveConstraint = liveTable?.constraints.get(name);
			if (
				liveConstraint === undefined ||
				liveConstraint.definition !== targetConstraint.definition
			) {
				const tableRegclass = quoteLiteral(quoteIdent(tableName));
				statements.push(
					[
						'DO $$',
						'BEGIN',
						'	IF NOT EXISTS (',
						'		SELECT 1 FROM pg_constraint',
						`		WHERE conname = ${quoteLiteral(name)}`,
						`			AND conrelid = to_regclass(${tableRegclass})`,
						'	) THEN',
						`		ALTER TABLE ${quoteIdent(tableName)} ADD CONSTRAINT ${quoteIdent(name)} ${targetConstraint.definition};`,
						'	END IF;',
						'END $$;',
					].join('\n'),
				);
			}
		}
	}

	// 4. Добавляем недостающие/изменившиеся индексы.
	for (const [tableName, targetTable] of target) {
		const liveTable = live.get(tableName);
		for (const [name, targetIndex] of targetTable.indexes) {
			const liveIndex = liveTable?.indexes.get(name);
			if (liveIndex === undefined || liveIndex.definition !== targetIndex.definition) {
				const definition = targetIndex.definition.replace(
					/^CREATE (UNIQUE )?INDEX /,
					'CREATE $1INDEX IF NOT EXISTS ',
				);
				statements.push(`${definition};`);
			}
		}
	}

	// 5. Удаляем лишние таблицы в конце.
	for (const [tableName] of live) {
		if (!target.has(tableName)) {
			warnings.push(`DROP TABLE ${tableName}: таблица и данные будут удалены`);
			statements.push(`DROP TABLE IF EXISTS ${quoteIdent(tableName)};`);
		}
	}

	return { statements, warnings };
}

function nextVersion(migrations: Migration[]): string {
	let max = 0;
	for (const migration of migrations) {
		const numericPrefix = Number.parseInt(migration.version.split('_')[0], 10);
		if (Number.isInteger(numericPrefix)) {
			max = Math.max(max, numericPrefix);
		}
	}
	return String(max + 1).padStart(4, '0');
}

let name = 'diff';
let dryRun = false;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
	const arg = args[index];
	if (arg === '--dry-run') {
		dryRun = true;
	} else if (arg === '--name') {
		name = args[++index] ?? '';
		if (name.length === 0) {
			console.error('[db-diff] --name требует значение.');
			process.exit(1);
		}
	} else if (arg === '--help' || arg === '-h') {
		console.log('Использование: bun scripts/db-diff.ts [--name <суффикс>] [--dry-run]');
		process.exit(0);
	} else {
		console.error(`[db-diff] неизвестный аргумент: ${arg}`);
		process.exit(1);
	}
}

const safeName = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
if (safeName.length === 0) {
	console.error('[db-diff] имя миграции после очистки пустое.');
	process.exit(1);
}

const migrations = await loadMigrations();
for (const migration of migrations) {
	// Иначе эталонная миграция во временной схеме может изменить public в рабочей БД.
	if (/\bpublic\./i.test(migration.sql)) {
		throw new Error(
			`[db-diff] миграция ${migration.version} явно ссылается на public.*; db-diff ожидает unqualified имена`,
		);
	}
}

const targetSchema = `dbdiff_${randomBytes(6).toString('hex')}`;
const database = new SQL(databaseUrl);

try {
	await waitForConnection(database);
	await database.unsafe(`CREATE SCHEMA ${targetSchema}`);

	let target: SchemaModel;
	let live: SchemaModel;
	try {
		for (const migration of migrations) {
			await database.begin(async (transaction) => {
				await transaction.unsafe(`SET LOCAL search_path TO ${targetSchema}, public`);
				await transaction.unsafe(migration.sql);
			});
		}
		target = await readSchema(database, targetSchema);
		live = await readSchema(database, liveSchema);
	} finally {
		await database.unsafe(`DROP SCHEMA IF EXISTS ${targetSchema} CASCADE`);
	}

	const { statements, warnings } = buildDiff(live, target);

	for (const warning of warnings) {
		console.warn(`[db-diff] ВНИМАНИЕ: ${warning}`);
	}

	if (statements.length === 0) {
		console.log('[db-diff] различий нет — миграция не создана.');
	} else {
		const version = nextVersion(migrations);
		const fileName = `${version}_${safeName}.sql`;
		const lines = [
			'-- Сгенерировано: scripts/db-diff.ts',
			`-- Эталон: db/migrations (${migrations.map((migration) => migration.version).join(', ')})`,
			...warnings.map((warning) => `-- ВНИМАНИЕ: ${warning}`),
			'-- Проверьте миграцию перед применением, особенно DROP/ALTER COLUMN.',
			'',
			...statements,
			'',
		];
		const content = lines.join('\n');

		if (dryRun) {
			console.log(content);
		} else {
			const relativePath = `db/migrations/${fileName}`;
			await Bun.write(new URL(`../${relativePath}`, import.meta.url), content);
			console.log(`[db-diff] отличий: ${statements.length}; создана миграция ${relativePath}`);
		}
	}
} catch (error) {
	console.error(`[db-diff] ошибка: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
} finally {
	await database.close();
}
