/** Signs edited tokens with Web Crypto: HMAC secrets, or private keys as PEM or JWK. */
import { base64ToBytes, bytesToBase64Url, child, parseDer, TAG } from '~/lib/asn1';
import {
	ALGORITHMS,
	checkAlgorithm,
	KeyError,
	jwkCandidates,
	keyCandidates,
	KTY,
	parseJson,
	secretBytes,
	type AlgSpec,
	type Jwk,
	type SecretEncoding,
} from './verify';

/** Check that `text` is a JSON object, and drop the white space between its tokens. */
function compactObject(text: string, name: string): { value: Record<string, unknown>; json: string } {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (err) {
		throw new Error(`The ${name} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new Error(`The ${name} must be a JSON object, such as {"sub": "123"}.`);
	// Working on the text keeps numbers too large for JavaScript exactly as typed.
	const json = text.replace(/("(?:\\.|[^"\\])*")|\s+/g, (_, string?: string) => string ?? '');
	return { value: value as Record<string, unknown>, json };
}

const encode = (text: string) => bytesToBase64Url(new TextEncoder().encode(text));

function hmacSecret(key: string, encoding: SecretEncoding, alg: string): Uint8Array {
	const trimmed = key.trim();
	if (trimmed.startsWith('-----BEGIN'))
		throw new KeyError(`${alg} signs with a shared secret, not a PEM key. Choose RS256, ES256 or EdDSA.`);
	if (trimmed.startsWith('{')) {
		const candidate = jwkCandidates(parseJson(trimmed), undefined).find((c) => c.jwk?.kty === 'oct');
		if (!candidate?.jwk?.k) throw new KeyError('The JWK has no "k" (the secret).');
		return base64ToBytes(candidate.jwk.k);
	}
	return secretBytes(key, encoding);
}

async function importPrivate(
	key: string,
	alg: string,
	spec: AlgSpec,
	kid: unknown,
): Promise<{ key: CryptoKey; spec: AlgSpec }> {
	const notPrivate = `${alg} needs a private key to sign: PEM (-----BEGIN PRIVATE KEY-----) or a JWK with "d".`;
	const trimmed = key.trim();
	if (!trimmed.startsWith('{') && !trimmed.includes('-----BEGIN')) throw new KeyError(notPrivate);
	if (trimmed.includes('BEGIN ENCRYPTED PRIVATE KEY'))
		throw new KeyError('This private key is encrypted. Decrypt it first, e.g. with openssl pkey.');
	const { candidates } = keyCandidates(trimmed, kid);
	const pem = candidates.find((c) => c.pkcs8);
	if (pem) {
		const used = checkAlgorithm(child(parseDer(pem.pkcs8!), 1, TAG.SEQUENCE), alg, spec);
		return {
			key: await crypto.subtle.importKey('pkcs8', pem.pkcs8 as BufferSource, used.importParams, false, [
				'sign',
			]),
			spec: used,
		};
	}
	const jwk = candidates.find((c) => c.jwk?.d)?.jwk;
	if (!jwk) throw new KeyError(notPrivate);
	if (jwk.kty !== KTY[spec.family])
		throw new KeyError(`This JWK is kty “${jwk.kty}”, but ${alg} needs kty “${KTY[spec.family]}”.`);
	if (spec.curve && jwk.crv !== spec.curve)
		throw new KeyError(`This is a ${jwk.crv} key, but ${alg} needs ${spec.curve}.`);
	const ed448 = jwk.crv === 'Ed448';
	const used = ed448 ? { ...spec, importParams: { name: 'Ed448' }, verifyParams: { name: 'Ed448' } } : spec;
	// Its own alg, use and key_ops may not allow signing with this algorithm: that is for us to check.
	const { alg: _alg, use: _use, key_ops: _ops, ext: _ext, ...bare } = jwk as Jwk;
	return { key: await crypto.subtle.importKey('jwk', bare, used.importParams, false, ['sign']), spec: used };
}

/**
 * Build and sign a token from its header and payload as JSON text. `key` is the HMAC secret or a
 * private key; `alg: "none"` gives an unsigned token.
 */
export async function signJwt(
	header: string,
	payload: string,
	key: string,
	encoding: SecretEncoding = 'utf8',
): Promise<string> {
	const head = compactObject(header, 'header');
	const body = compactObject(payload, 'payload');
	const input = `${encode(head.json)}.${encode(body.json)}`;
	const alg = head.value.alg;
	if (typeof alg !== 'string' || alg === '')
		throw new Error('The header needs an "alg", such as {"alg": "HS256"}.');
	if (alg === 'none') return `${input}.`;
	const spec = Object.hasOwn(ALGORITHMS, alg) ? ALGORITHMS[alg] : undefined;
	if (!spec)
		throw new Error(`Can't sign with “${alg}”. Use one of: ${Object.keys(ALGORITHMS).join(', ')} or none.`);
	if (key.trim() === '')
		throw new KeyError(
			spec.family === 'hmac'
				? 'Enter the secret to sign with.'
				: 'Enter the private key to sign with (PEM or JWK).',
		);
	const data = new TextEncoder().encode(input);
	let signature: ArrayBuffer;
	try {
		if (spec.family === 'hmac') {
			const secret = hmacSecret(key, encoding, alg);
			if (!secret.length) throw new KeyError('The secret is empty.');
			const cryptoKey = await crypto.subtle.importKey(
				'raw',
				secret as BufferSource,
				spec.importParams,
				false,
				['sign'],
			);
			signature = await crypto.subtle.sign(spec.verifyParams, cryptoKey, data);
		} else {
			const imported = await importPrivate(key, alg, spec, head.value.kid);
			signature = await crypto.subtle.sign(imported.spec.verifyParams, imported.key, data);
		}
	} catch (err) {
		if (err instanceof KeyError) throw err;
		if (err instanceof Error && err.name === 'NotSupportedError')
			throw new Error(`This browser can't sign with ${alg}.`);
		throw new Error(`Could not use this key: ${(err instanceof Error && err.message) || 'it is not valid'}`);
	}
	return `${input}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

/** Set (or with `undefined`, remove) one member of a JSON object given as text, re-indenting it. */
export function setClaim(text: string, name: string, value: unknown): string {
	const object = compactObject(text.trim() || '{}', 'payload').value;
	if (value === undefined) delete object[name];
	else object[name] = value;
	return JSON.stringify(object, null, 2);
}
