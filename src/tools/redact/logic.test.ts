import { describe, expect, it } from 'vitest';
import { parseCustomTerms } from '~/lib/secrets';
import { GROUPS, kindsFor, redact, restore, type GroupId } from './logic';

const ALL = kindsFor(Object.keys(GROUPS) as GroupId[]);

describe('redact', () => {
	it('replaces each distinct value with a numbered placeholder', () => {
		const text =
			'Email jane@example.com and JANE@example.com, then bob@example.com. Key: AKIAIOSFODNN7EXAMPLE';
		const result = redact(text, { kinds: ALL });
		expect(result.text).toBe('Email [EMAIL_1] and [EMAIL_1], then [EMAIL_2]. Key: [API_KEY_1]');
		expect([...result.mapping]).toEqual([
			['[EMAIL_1]', 'jane@example.com'],
			['[EMAIL_2]', 'bob@example.com'],
			['[API_KEY_1]', 'AKIAIOSFODNN7EXAMPLE'],
		]);
		expect(result.counts).toEqual([
			{ prefix: 'EMAIL', distinct: 2, occurrences: 3 },
			{ prefix: 'API_KEY', distinct: 1, occurrences: 1 },
		]);
	});

	it('keeps the variable name and replaces only the value', () => {
		expect(redact('DB_PASSWORD=hunter2!x\nAPI_SECRET="Zx81!kq_LmN0"', { kinds: ALL }).text).toBe(
			'DB_PASSWORD=[PASSWORD_1]\nAPI_SECRET="[SECRET_1]"',
		);
		expect(redact('postgres://admin:s3cr3t@db.internal/app', { kinds: ALL }).text).toBe(
			'postgres://[CREDENTIALS_1]@db.internal/app',
		);
	});

	it('only redacts the categories that are switched on', () => {
		const text = 'jane@example.com from 10.0.0.1 with sk_live_51HxYzAbCdEfGhIjKlMnOpQrSt';
		expect(redact(text, { kinds: kindsFor(['secrets']) }).text).toBe(
			'jane@example.com from 10.0.0.1 with [API_KEY_1]',
		);
		expect(redact(text, { kinds: kindsFor(['email', 'ip']) }).text).toBe(
			'[EMAIL_1] from [IP_1] with sk_live_51HxYzAbCdEfGhIjKlMnOpQrSt',
		);
		expect(redact(text, { kinds: [] }).text).toBe(text);
	});

	it('treats spellings of the same phone or card number as one value', () => {
		const result = redact(
			'Call +1 555 123 4567 or +1-555-123-4567. Card 4111 1111 1111 1111 / 4111111111111111',
			{
				kinds: ALL,
			},
		);
		expect(result.text).toBe('Call [PHONE_1] or [PHONE_1]. Card [CARD_1] / [CARD_1]');
	});

	it('redacts custom terms with their own placeholder names', () => {
		const custom = parseCustomTerms('Acme Corp = COMPANY\nJane Doe = PERSON\nProject Falcon');
		const result = redact('Jane Doe at ACME CORP leads Project Falcon.', { kinds: ALL, custom });
		expect(result.text).toBe('[PERSON_1] at [COMPANY_1] leads [TERM_1].');
	});

	it('does not reuse placeholder numbers already in the text', () => {
		expect(redact('[EMAIL_1] wrote to bob@example.com', { kinds: ALL }).text).toBe(
			'[EMAIL_1] wrote to [EMAIL_2]',
		);
	});

	it('leaves text without findings alone', () => {
		const result = redact('Nothing to see here.', { kinds: ALL });
		expect(result).toMatchObject({ text: 'Nothing to see here.', counts: [] });
		expect(result.mapping.size).toBe(0);
	});
});

describe('restore', () => {
	it('puts the original values back into a reply', () => {
		const { mapping } = redact('Contact jane@example.com, key AKIAIOSFODNN7EXAMPLE', { kinds: ALL });
		const reply = 'Rotate [API_KEY_1] and tell [EMAIL_1]. Also \\[EMAIL_1\\] in markdown, and [EMAIL_9].';
		expect(restore(reply, mapping)).toEqual({
			text: 'Rotate AKIAIOSFODNN7EXAMPLE and tell jane@example.com. Also jane@example.com in markdown, and [EMAIL_9].',
			restored: 3,
			unknown: ['[EMAIL_9]'],
		});
	});

	it('round-trips a redacted text exactly', () => {
		const text = [
			'DB_PASSWORD=hunter2!x',
			'DATABASE_URL=postgres://admin:s3cr3tPass@db.internal:5432/app',
			'Contact jane.doe@example.com or +44 20 7946 0958 from 192.168.1.10',
			'Card 4111 1111 1111 1111, IBAN GB82 WEST 1234 5698 7654 32',
			'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc123def456',
			'-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----',
		].join('\n');
		const result = redact(text, { kinds: ALL });
		expect(result.text).not.toMatch(/hunter2|s3cr3t|jane|7946|192\.168|4111|WEST|eyJ|MIIE/);
		expect(restore(result.text, result.mapping).text).toBe(text);
	});

	it('handles API_KEY style prefixes with underscores', () => {
		const mapping = new Map([
			['[API_KEY_12]', 'k'],
			['[PRIVATE_KEY_1]', 'p'],
		]);
		expect(restore('[API_KEY_12] [PRIVATE_KEY_1]', mapping).text).toBe('k p');
	});
});
