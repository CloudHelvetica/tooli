/** Dialects and examples: what the page needs without loading the formatter. */
import type { SqlLanguage } from 'sql-formatter';

/** The dialects sql-formatter knows, in the order the page lists them. */
export const DIALECTS = [
	{ value: 'sql', label: 'Standard SQL' },
	{ value: 'postgresql', label: 'PostgreSQL' },
	{ value: 'mysql', label: 'MySQL' },
	{ value: 'mariadb', label: 'MariaDB' },
	{ value: 'sqlite', label: 'SQLite' },
	{ value: 'transactsql', label: 'SQL Server (T-SQL)' },
	{ value: 'bigquery', label: 'Google BigQuery' },
	{ value: 'snowflake', label: 'Snowflake' },
	{ value: 'plsql', label: 'Oracle PL/SQL' },
	{ value: 'redshift', label: 'Amazon Redshift' },
	{ value: 'duckdb', label: 'DuckDB' },
	{ value: 'clickhouse', label: 'ClickHouse' },
	{ value: 'trino', label: 'Trino / Presto' },
	{ value: 'spark', label: 'Spark SQL' },
	{ value: 'hive', label: 'Apache Hive' },
	{ value: 'db2', label: 'IBM Db2' },
	{ value: 'db2i', label: 'IBM Db2 for i' },
	{ value: 'singlestoredb', label: 'SingleStore' },
	{ value: 'tidb', label: 'TiDB' },
	{ value: 'n1ql', label: 'Couchbase N1QL' },
] as const satisfies readonly { value: SqlLanguage; label: string }[];

export type Dialect = (typeof DIALECTS)[number]['value'];

export const isDialect = (value: string): value is Dialect => DIALECTS.some((d) => d.value === value);

const DEFAULT_SAMPLE = `select c.id, c.name, count(o.id) as orders, sum(o.total) as revenue
from customers c left join orders o on o.customer_id = c.id
where c.created_at >= '2024-01-01' and (c.country = 'GB' or c.country = 'IE') -- UK and Ireland
group by c.id, c.name having count(o.id) > 2 order by revenue desc limit 10;
insert into audit_log (event, detail) values ('report', 'It''s done');`;

/** Example queries; a dialect without its own gets the standard one. */
export const SAMPLES: Partial<Record<Dialect, string>> & { sql: string } = {
	sql: DEFAULT_SAMPLE,
	postgresql: `with recent as (select user_id, max(created_at) as last_seen from events where kind = any($1::text[]) group by user_id)
select u.id, u.email, r.last_seen, u.settings->>'theme' as theme
from users u join recent r using (user_id) where r.last_seen > now() - interval '30 days'
order by r.last_seen desc nulls last;
create function touch() returns trigger as $$ begin new.updated_at := now(); return new; end; $$ language plpgsql;`,
	mysql: `select \`order\`.id, date_format(\`order\`.placed_at, '%Y-%m') as month, sum(line.qty * line.price) as total
from \`order\` inner join order_line line on line.order_id = \`order\`.id
where \`order\`.status in ('paid', 'shipped') and line.note <> 'Don\\'t count' # skip test lines
group by \`order\`.id, month with rollup;`,
	transactsql: `select top (10) p.[Name], p.ListPrice, isnull(c.[Name], N'Uncategorised') as Category
from Production.Product as p left outer join Production.ProductCategory c on c.ProductCategoryID = p.ProductCategoryID
where p.ListPrice > @minPrice and p.SellEndDate is null order by p.ListPrice desc;
declare @n int = (select count(*) from Production.Product);`,
	bigquery: `select repo.name, count(*) as stars, array_agg(distinct actor.login limit 5) as some_users
from \`githubarchive.day.2024*\` where type = 'WatchEvent' and _table_suffix between '0101' and '0131'
group by 1 order by stars desc limit 20;`,
	snowflake: `select v:customer.name::string as customer, f.value:sku::string as sku, f.value:qty::number as qty
from raw_orders, lateral flatten(input => v:items) f
where v:placed_at::timestamp_ntz >= dateadd(day, -7, current_timestamp()) qualify row_number() over (partition by sku order by qty desc) = 1;`,
	plsql: `select e.employee_id, e.last_name, d.department_name, nvl(e.commission_pct, 0) as commission
from employees e join departments d on d.department_id = e.department_id
where e.hire_date > to_date('2020-01-01', 'YYYY-MM-DD') and rownum <= 10 order by e.last_name;`,
};

export const sampleFor = (dialect: Dialect): string => SAMPLES[dialect] ?? SAMPLES.sql;
