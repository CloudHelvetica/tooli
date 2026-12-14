import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'SQL Formatter',
	description:
		'Format or minify SQL for PostgreSQL, MySQL, SQL Server, SQLite, BigQuery, Snowflake, Oracle and more.',
	icon: 'database',
	category: 'data',
	keywords: [
		'sql',
		'format',
		'formatter',
		'beautify',
		'prettify',
		'minify',
		'query',
		'postgres',
		'postgresql',
		'mysql',
		'mariadb',
		'sqlite',
		'sql server',
		't-sql',
		'bigquery',
		'snowflake',
		'oracle',
		'pl/sql',
	],
	credits: [{ name: 'sql-formatter', url: 'https://github.com/sql-formatter-org/sql-formatter' }],
});
