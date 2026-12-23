import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SQL } from 'bun';
import {
	columnDefinition,
	liveSchema,
	quoteIdent,
	readSchema,
	type Constraint,
	type TableModel,
} from './db-schema';
import { waitForConnection } from './migrate';
import { databaseUrl } from './db-config';

const constraintOrder: Record<string, number> = {
	p: 0,
	u: 1,
	c: 2,
	f: 3,
};

let outputPath = 'db/dump.sql';
let toStdout = false;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
	const arg = args[index];
	if (arg === '--output' || arg === '-o') {
		outputPath = args[++index] ?? '';
		if (outputPath.length === 0) {
			console.error('[db-dump] --output требует путь к файлу.');
			process.exit(1);
		}
	} else if (arg === '--stdout') {
		toStdout = true;
	} else if (arg === '--help' || arg === '-h') {
		console.log(
			'Использование: bun scripts/db-dump.ts [--output db/dump.sql] [--stdout]',
		);
		process.exit(0);
	} else {
		console.error(`[db-dump] неизвестный аргумент: ${arg}`);
		process.exit(1);
	}
}

function renderTable(table: TableModel): string {
	const columns = [...table.columns.values()].map(
		(column) => `\t${columnDefinition(column)}`,
	);
	return `CREATE TABLE ${quoteIdent(table.name)} (\n${columns.join(',\n')}\n);`;
}

const database = new SQL(databaseUrl);

try {
	await waitForConnection(database);

	const schema = await readSchema(database, liveSchema);
	const sequenceRows = (await database`
		SELECT
			seq.relname AS name,
			format_type(s.seqtypid, NULL) AS data_type,
			s.seqstart::text AS start_value,
			s.seqincrement::text AS increment_by,
			s.seqmin::text AS min_value,
			s.seqmax::text AS max_value,
			s.seqcache::text AS cache_size,
			s.seqcycle AS cycle,
			tbl.relname AS owned_table,
			att.attname AS owned_column
		FROM pg_class seq
		JOIN pg_namespace n ON n.oid = seq.relnamespace
		JOIN pg_sequence s ON s.seqrelid = seq.oid
		LEFT JOIN pg_depend dep
			ON dep.objid = seq.oid
			AND dep.classid = 'pg_class'::regclass
			AND dep.refclassid = 'pg_class'::regclass
			AND dep.deptype IN ('a', 'i')
		LEFT JOIN pg_class tbl ON tbl.oid = dep.refobjid
		LEFT JOIN pg_attribute att
			ON att.attrelid = dep.refobjid AND att.attnum = dep.refobjsubid
		WHERE n.nspname = ${liveSchema} AND seq.relkind = 'S'
		ORDER BY seq.relname
	`) as Array<{
		name: string;
		data_type: string;
		start_value: string;
		increment_by: string;
		min_value: string;
		max_value: string;
		cache_size: string;
		cycle: boolean;
		owned_table: string | null;
		owned_column: string | null;
	}>;

	const sequenceStatements = sequenceRows.map((row) => {
		const options = [
			`AS ${row.data_type}`,
			`START WITH ${row.start_value}`,
			`INCREMENT BY ${row.increment_by}`,
			`MINVALUE ${row.min_value}`,
			`MAXVALUE ${row.max_value}`,
			`CACHE ${row.cache_size}`,
			row.cycle ? 'CYCLE' : 'NO CYCLE',
		].join(' ');
		return `CREATE SEQUENCE IF NOT EXISTS ${quoteIdent(row.name)} ${options};`;
	});
	const sequenceOwnerStatements = sequenceRows
		.filter(
			(row): row is typeof row & { owned_table: string; owned_column: string } =>
				row.owned_table !== null && row.owned_column !== null,
		)
		.map(
			(row) =>
				`ALTER SEQUENCE ${quoteIdent(row.name)} OWNED BY ${quoteIdent(row.owned_table)}.${quoteIdent(row.owned_column)};`,
		);

	const tableStatements: string[] = [];
	const constraints: Array<{ tableName: string; constraint: Constraint }> = [];
	const indexStatements: string[] = [];

	for (const table of schema.values()) {
		tableStatements.push(renderTable(table));
		for (const constraint of table.constraints.values()) {
			constraints.push({ tableName: table.name, constraint });
		}
		for (const index of table.indexes.values()) {
			indexStatements.push(`${index.definition};`);
		}
	}

	constraints.sort(
		(left, right) =>
			constraintOrder[left.constraint.kind] - constraintOrder[right.constraint.kind],
	);
	const constraintStatements = constraints.map(
		({ tableName, constraint }) =>
			`ALTER TABLE ${quoteIdent(tableName)} ADD CONSTRAINT ${quoteIdent(constraint.name)} ${constraint.definition};`,
	);

	const lines = [
		'-- Сгенерировано: scripts/db-dump.ts (только схема public, без данных)',
		`-- Таблиц: ${schema.size}`,
		'',
		...sequenceStatements,
		...(sequenceStatements.length > 0 && tableStatements.length > 0 ? [''] : []),
		...tableStatements,
		...(sequenceOwnerStatements.length > 0 ? ['', ...sequenceOwnerStatements] : []),
		...(constraintStatements.length > 0 ? ['', ...constraintStatements] : []),
		...(indexStatements.length > 0 ? ['', ...indexStatements] : []),
		'',
	];
	const content = lines.join('\n');

	if (toStdout) {
		console.log(content);
	} else {
		await mkdir(dirname(outputPath), { recursive: true });
		await Bun.write(outputPath, content);
		console.log(`[db-dump] схема сохранена в ${outputPath}`);
	}
} catch (error) {
	console.error(`[db-dump] ошибка: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
} finally {
	await database.close();
}
