import { describe, expect, it } from 'vitest';
import { countStatements, describeError, DIALECTS, formatSql, minifySql, sampleFor, SAMPLES } from './logic';

describe('formatSql', () => {
	it('formats with upper-case keywords, functions and types by default', () => {
		expect(formatSql("select count(*), cast(a as varchar(10)) from t where x in (1,2) and y like '%a'")).toBe(
			[
				'SELECT',
				'  COUNT(*),',
				'  CAST(a AS VARCHAR(10))',
				'FROM',
				'  t',
				'WHERE',
				'  x IN (1, 2)',
				"  AND y LIKE '%a'",
			].join('\n'),
		);
	});

	it('applies keyword case, indent and lines between queries', () => {
		expect(formatSql('SELECT a FROM t; SELECT b FROM u', { keywordCase: 'lower', indent: 4 })).toBe(
			'select\n    a\nfrom\n    t;\n\nselect\n    b\nfrom\n    u',
		);
		expect(formatSql('select a from t;select b', { indent: 'tab', linesBetweenQueries: 0 })).toBe(
			'SELECT\n\ta\nFROM\n\tt;\nSELECT\n\tb',
		);
		expect(formatSql('Select A from T', { keywordCase: 'preserve' })).toBe('Select\n  A\nfrom\n  T');
	});

	it('keeps strings, quoted names and comments untouched', () => {
		const out = formatSql(`select "Mixed  Case", 'it''s   here' -- note\nfrom t`, { keywordCase: 'upper' });
		expect(out).toContain('"Mixed  Case"');
		expect(out).toContain("'it''s   here'");
		expect(out).toContain('-- note');
	});

	it('understands dialect syntax', () => {
		expect(formatSql('select [a b] from dbo.t where @x = 1', { dialect: 'transactsql' })).toContain('[a b]');
		expect(formatSql('select $1::int, x->>"k" from t', { dialect: 'postgresql' })).toContain('$1::INT');
		expect(formatSql('select `a` from t # c', { dialect: 'mysql' })).toContain('`a`');
		expect(formatSql('')).toBe('');
		expect(formatSql('  \n ')).toBe('');
	});

	it('formats every sample in its dialect', () => {
		for (const { value } of DIALECTS) {
			expect(formatSql(sampleFor(value), { dialect: value }).length).toBeGreaterThan(50);
		}
	});

	it('gives readable errors with the position', () => {
		expect(() => formatSql("select 'oops from t")).toThrow(
			"Can't read the SQL at line 1, column 8, near “'oops from”. Is a closing quote missing?",
		);
		expect(() => formatSql('select a from t where x = :x')).toThrow(
			"Can't read the SQL at line 1, column 27, near “:x”. If the SQL is written for a particular database, choose its dialect.",
		);
		expect(() => formatSql('select *\nfrom t where (a = 1')).toThrow(
			'The SQL ends too soon (line 2, column 20). Is a closing bracket, quote or keyword missing?',
		);
		expect(() => formatSql('select ) from t', { dialect: 'postgresql' })).toThrow(
			"Can't read the SQL at line 1, column 8: unexpected “)”. Check the SQL, or try another dialect.",
		);
		expect(describeError(new Error('Something else\nwith a trace'))).toBe('Something else');
	});
});

describe('minifySql', () => {
	it('removes comments and spaces that are not needed', () => {
		expect(minifySql('SELECT a ,  b\n  FROM t  -- trailing\n WHERE x = 1 /* block */ AND y <> 2 ;')).toBe(
			'SELECT a,b FROM t WHERE x=1 AND y<>2;',
		);
		expect(minifySql('select count( * ) from t where (a + 1) > 2')).toBe(
			'select count(*)from t where(a+1)>2',
		);
	});

	it('never merges two operators into a different token', () => {
		expect(minifySql('select a - -1, b / *c, d < = e, f - - g')).toBe('select a- -1,b/ *c,d< =e,f- -g');
		expect(minifySql('select 1 .5, a . b')).toBe('select 1 .5,a.b');
		expect(minifySql('select x::int, y :: text')).toBe('select x::int,y::text');
		// PostgreSQL operators may contain @ and #; numbers can't run into words.
		expect(minifySql('select @ -5, - @x, 3 # -1, 5. as five, t . c', 'postgresql')).toBe(
			'select @ -5,- @x,3 # -1,5. as five,t.c',
		);
	});

	it('leaves strings and quoted names alone', () => {
		expect(minifySql(`select 'a  --  b', "x  y", 'it''s /* not */ a comment'`)).toBe(
			`select 'a  --  b',"x  y",'it''s /* not */ a comment'`,
		);
		expect(minifySql("select N'  x  ' , E'a\\'  b' from t", 'postgresql')).toBe(
			"select N'  x  ',E'a\\'  b' from t",
		);
		// Without E, a backslash is an ordinary character in PostgreSQL.
		expect(minifySql("select 'C:\\' , 2", 'postgresql')).toBe("select 'C:\\',2");
		expect(minifySql("select 'it\\'s  ok' , 1", 'mysql')).toBe("select 'it\\'s  ok',1");
		expect(minifySql('select `a  b` , [c  d]', 'mysql')).toBe('select `a  b`,[c d]');
		expect(minifySql('select [c  d] , 1', 'transactsql')).toBe('select [c  d],1');
		expect(minifySql("select 'one'\n  'two'")).toBe("select 'one'\n'two'");
	});

	it('handles dialect-specific strings and comments', () => {
		expect(minifySql('select $$ a  b $$ ,  $fn$ x ; $$ y $fn$', 'postgresql')).toBe(
			'select $$ a  b $$,$fn$ x ; $$ y $fn$',
		);
		expect(minifySql('select a$b , $1 from t', 'postgresql')).toBe('select a$b,$1 from t');
		expect(minifySql('select 1 # note\n, 2', 'mysql')).toBe('select 1,2');
		// In MySQL `--` only starts a comment when a space follows.
		expect(minifySql('select a --1\n from t', 'mysql')).toBe('select a--1 from t');
		expect(minifySql('select a -- c\n from t', 'mysql')).toBe('select a from t');
		expect(minifySql('select 1 // note\n, 2', 'snowflake')).toBe('select 1,2');
		expect(minifySql("select '''it's  ''' , 2", 'bigquery')).toBe("select '''it's  ''',2");
		expect(minifySql("select q'[it's  here]' , 2 from dual", 'plsql')).toBe(
			"select q'[it's  here]',2 from dual",
		);
		expect(minifySql('select /* a /* nested */ still comment */ 1', 'postgresql')).toBe('select 1');
		expect(minifySql('select /* a /* not nested */ 1', 'mysql')).toBe('select 1');
	});

	it('keeps optimiser hints and MySQL executable comments', () => {
		expect(minifySql('SELECT  /*+ INDEX(t idx) */  a FROM t', 'plsql')).toBe(
			'SELECT /*+ INDEX(t idx) */ a FROM t',
		);
		expect(minifySql('CREATE TABLE t (a int) /*!50100 ENGINE=InnoDB */ ;', 'mysql')).toBe(
			'CREATE TABLE t(a int)/*!50100 ENGINE=InnoDB */;',
		);
	});

	it('keeps client commands on lines of their own', () => {
		expect(minifySql('select 1\nGO\n  select 2\ngo 3\nselect 3', 'transactsql')).toBe(
			'select 1\nGO\nselect 2\ngo 3\nselect 3',
		);
		expect(minifySql('DELIMITER //\ncreate procedure p() begin select 1; end //\nDELIMITER ;', 'mysql')).toBe(
			'DELIMITER //\ncreate procedure p()begin select 1;end//\nDELIMITER ;',
		);
		expect(minifySql('begin\n  null;\nend;\n/\n', 'plsql')).toBe('begin null;end;\n/');
		// GOTO is not GO.
		expect(minifySql('GOTO  done', 'transactsql')).toBe('GOTO done');
	});

	it('reports unterminated strings and comments with their position', () => {
		expect(() => minifySql("select 1,\n  'oops")).toThrow(
			'Unterminated string starting at line 2, column 3.',
		);
		expect(() => minifySql('select "a')).toThrow('Unterminated quoted name starting at line 1, column 8.');
		expect(() => minifySql('select 1 /* open')).toThrow(
			'Unterminated comment starting at line 1, column 10.',
		);
		expect(() => minifySql('select $$ x', 'postgresql')).toThrow('Unterminated $-quoted string');
		expect(minifySql('')).toBe('');
	});

	it('produces SQL that formats to the same result as the original', () => {
		for (const { value } of DIALECTS) {
			const sample = sampleFor(value);
			const strip = (sql: string) =>
				formatSql(sql, { dialect: value }).replace(/\s*--[^\n]*|\s*#[^\n]*/g, '');
			expect(strip(minifySql(sample, value)), value).toBe(strip(sample));
		}
	});
});

describe('countStatements', () => {
	it('counts statements outside strings and comments', () => {
		expect(countStatements("select ';'; -- ;\nselect 2;")).toBe(2);
		expect(countStatements('select 1; select 2')).toBe(2);
		expect(countStatements(';;')).toBe(0);
		expect(countStatements('')).toBe(0);
		expect(countStatements('select 1\nGO\nselect 2\nGO', 'transactsql')).toBe(2);
		expect(countStatements(SAMPLES.sql)).toBe(2);
	});
});
