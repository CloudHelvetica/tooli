/**
 * JWT signature verification with Web Crypto: HMAC secrets, and RSA, RSA-PSS, ECDSA and Ed25519
 * public keys as PEM, certificates, JWK or JWKS. Runs in the browser and in Node.
 */
import {
	base64ToBytes,
	child,
	CLASS,
	encodeDer,
	encodeOid,
	is,
	parseDer,
	parsePem,
	readOid,
	TAG,
	type Asn1,
} from '~/lib/asn1';
import { decodeJwt } from './logic';

export type SecretEncoding = 'utf8' | 'base64';
export type VerifyStatus = 'valid' | 'invalid' | 'unsupported' | 'error';

export interface VerifyResult {
	status: VerifyStatus;
	message: string;
	/** Something worth knowing even when the signature is valid. */
	warning?: string;
}

type Family = 'hmac' | 'rsa' | 'ec' | 'okp';

export interface AlgSpec {
	family: Family;
	importParams: AlgorithmIdentifier | HmacImportParams | RsaHashedImportParams | EcKeyImportParams;
	verifyParams: AlgorithmIdentifier | RsaPssParams | EcdsaParams;
	curve?: string;
	/** Raw signature length for ECDSA (r and s side by side). */
	signatureLength?: number;
}

const hmac = (hash: string): AlgSpec => ({
	family: 'hmac',
	importParams: { name: 'HMAC', hash },
	verifyParams: { name: 'HMAC' },
});
const rsa = (hash: string): AlgSpec => ({
	family: 'rsa',
	importParams: { name: 'RSASSA-PKCS1-v1_5', hash },
	verifyParams: { name: 'RSASSA-PKCS1-v1_5' },
});
const pss = (hash: string, saltLength: number): AlgSpec => ({
	family: 'rsa',
	importParams: { name: 'RSA-PSS', hash },
	verifyParams: { name: 'RSA-PSS', saltLength },
});
const ec = (curve: string, hash: string, signatureLength: number): AlgSpec => ({
	family: 'ec',
	curve,
	importParams: { name: 'ECDSA', namedCurve: curve },
	verifyParams: { name: 'ECDSA', hash },
	signatureLength,
});
const eddsa: AlgSpec = {
	family: 'okp',
	importParams: { name: 'Ed25519' },
	verifyParams: { name: 'Ed25519' },
};

export const ALGORITHMS: Record<string, AlgSpec> = {
	HS256: hmac('SHA-256'),
	HS384: hmac('SHA-384'),
	HS512: hmac('SHA-512'),
	RS256: rsa('SHA-256'),
	RS384: rsa('SHA-384'),
	RS512: rsa('SHA-512'),
	PS256: pss('SHA-256', 32),
	PS384: pss('SHA-384', 48),
	PS512: pss('SHA-512', 64),
	ES256: ec('P-256', 'SHA-256', 64),
	ES384: ec('P-384', 'SHA-384', 96),
	ES512: ec('P-521', 'SHA-512', 132),
	EdDSA: eddsa,
	Ed25519: eddsa,
};

/** Whether the token's algorithm needs a shared secret rather than a public key. */
export function usesSecret(alg: unknown): boolean {
	return typeof alg === 'string' && ALGORITHMS[alg]?.family === 'hmac';
}

// ---------------------------------------------------------------------------------------------
// Keys

const OID = {
	RSA: '1.2.840.113549.1.1.1',
	RSA_PSS: '1.2.840.113549.1.1.10',
	EC: '1.2.840.10045.2.1',
	ED25519: '1.3.101.112',
	ED448: '1.3.101.113',
};
const CURVE_OIDS: Record<string, string> = {
	'1.2.840.10045.3.1.7': 'P-256',
	'1.3.132.0.34': 'P-384',
	'1.3.132.0.35': 'P-521',
	'1.3.132.0.10': 'secp256k1',
};

export class KeyError extends Error {}

export interface KeyCandidate {
	describe: string;
	/** Present for keys given as JWK. */
	jwk?: JsonWebKey & { kid?: string; alg?: string; use?: string };
	spki?: Uint8Array;
	pkcs8?: Uint8Array;
}

/** The SubjectPublicKeyInfo inside an X.509 certificate. */
function certificateSpki(der: Uint8Array): Uint8Array {
	const tbs = child(parseDer(der), 0, TAG.SEQUENCE);
	const offset = is(tbs.children[0], 0, CLASS.CONTEXT) ? 1 : 0;
	return child(tbs, offset + 5, TAG.SEQUENCE).der;
}

/** PKCS#1 `RSA PUBLIC KEY` → SubjectPublicKeyInfo. */
function rsaPublicToSpki(pkcs1: Uint8Array): Uint8Array {
	const algorithm = encodeDer(0x30, encodeOid(OID.RSA), new Uint8Array([0x05, 0x00]));
	return encodeDer(0x30, algorithm, encodeDer(0x03, new Uint8Array([0]), pkcs1));
}

/** PKCS#1 `RSA PRIVATE KEY` or SEC1 `EC PRIVATE KEY` → PKCS#8. */
function toPkcs8(label: string, der: Uint8Array): Uint8Array {
	let algorithm: Uint8Array;
	if (label === 'RSA PRIVATE KEY') {
		algorithm = encodeDer(0x30, encodeOid(OID.RSA), new Uint8Array([0x05, 0x00]));
	} else {
		const params = parseDer(der).children.find((n) => is(n, 0, CLASS.CONTEXT));
		if (!params) throw new KeyError('This EC private key does not say which curve it uses.');
		algorithm = encodeDer(0x30, encodeOid(OID.EC), params.children[0]!.der);
	}
	return encodeDer(0x30, new Uint8Array([0x02, 0x01, 0x00]), algorithm, encodeDer(0x04, der));
}

export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		throw new KeyError('The key looks like JSON but is not valid JSON.');
	}
}

export type Jwk = NonNullable<KeyCandidate['jwk']>;

export function jwkCandidates(json: unknown, kid: unknown): KeyCandidate[] {
	if (typeof json !== 'object' || json === null) throw new KeyError('Expected a JWK or JWKS object.');
	const set = (json as { keys?: unknown }).keys;
	if (Array.isArray(set)) {
		let keys = set.filter((k): k is Jwk => typeof k === 'object' && k !== null && 'kty' in k);
		keys = keys.filter((k) => k.use !== 'enc');
		if (typeof kid === 'string') {
			keys = keys.filter((k) => k.kid === kid);
			if (keys.length === 0) throw new KeyError(`No key in the set has the token's kid "${kid}".`);
		}
		if (keys.length === 0) throw new KeyError('The key set has no signing keys.');
		return keys.map((jwk) => ({
			jwk,
			describe: jwk.kid ? `the key with kid “${jwk.kid}” from the key set` : 'a key from the key set',
		}));
	}
	if (!('kty' in json)) throw new KeyError('A JWK needs a "kty" member; a JWKS needs "keys".');
	const jwk = json as Jwk;
	return [{ jwk, describe: jwk.kid ? `the JWK with kid “${jwk.kid}”` : 'the JWK' }];
}

export function keyCandidates(text: string, kid: unknown): { candidates: KeyCandidate[]; warning?: string } {
	const trimmed = text.trim();
	if (trimmed.startsWith('{')) return { candidates: jwkCandidates(parseJson(trimmed), kid) };
	if (trimmed.includes('-----BEGIN')) {
		const blocks = parsePem(trimmed);
		if (blocks.length === 0) throw new KeyError('The PEM block has no matching END line.');
		const candidates: KeyCandidate[] = [];
		let warning: string | undefined;
		for (const { label, der } of blocks) {
			if (label === 'PUBLIC KEY') candidates.push({ spki: der, describe: 'the public key' });
			else if (label === 'RSA PUBLIC KEY')
				candidates.push({ spki: rsaPublicToSpki(der), describe: 'the RSA public key' });
			else if (label === 'CERTIFICATE')
				candidates.push({ spki: certificateSpki(der), describe: "the certificate's public key" });
			else if (label === 'PRIVATE KEY' || label === 'RSA PRIVATE KEY' || label === 'EC PRIVATE KEY') {
				const pkcs8 = label === 'PRIVATE KEY' ? der : toPkcs8(label, der);
				candidates.push({ pkcs8, describe: 'the public half of the private key' });
				warning =
					'You pasted a private key. Only its public half was used, but keep private keys to yourself.';
			} else if (label === 'ENCRYPTED PRIVATE KEY') {
				throw new KeyError('This private key is encrypted. Paste the public key or certificate instead.');
			}
		}
		if (candidates.length === 0) throw new KeyError('Paste a PUBLIC KEY, CERTIFICATE, JWK or JWKS.');
		return { candidates, warning };
	}
	// Bare base64: a public key or certificate without its PEM lines.
	let der: Uint8Array;
	try {
		der = base64ToBytes(trimmed);
		parseDer(der);
	} catch {
		throw new KeyError(
			'Paste the public key as PEM (-----BEGIN PUBLIC KEY-----), a certificate, a JWK or a JWKS.',
		);
	}
	try {
		return { candidates: [{ spki: certificateSpki(der), describe: "the certificate's public key" }] };
	} catch {
		return { candidates: [{ spki: der, describe: 'the public key' }] };
	}
}

/** Check that a key's AlgorithmIdentifier suits the token's algorithm. */
export function checkAlgorithm(algorithm: Asn1, alg: string, spec: AlgSpec): AlgSpec {
	const oid = readOid(child(algorithm, 0));
	const family: Family | undefined =
		oid === OID.RSA || oid === OID.RSA_PSS
			? 'rsa'
			: oid === OID.EC
				? 'ec'
				: oid === OID.ED25519 || oid === OID.ED448
					? 'okp'
					: undefined;
	if (!family) throw new KeyError(`This key's algorithm (${oid}) can't verify ${alg} tokens.`);
	if (family !== spec.family)
		throw new KeyError(`This is ${keyName(family)}, but ${alg} needs ${keyName(spec.family)}.`);
	if (family === 'ec') {
		const params = algorithm.children[1];
		const curve =
			params && is(params, TAG.OID) ? (CURVE_OIDS[readOid(params)] ?? readOid(params)) : 'unknown';
		if (curve !== spec.curve) throw new KeyError(`This is a ${curve} key, but ${alg} needs ${spec.curve}.`);
	}
	if (oid === OID.ED448) return { ...spec, importParams: { name: 'Ed448' }, verifyParams: { name: 'Ed448' } };
	return spec;
}

function keyName(family: Family): string {
	return { hmac: 'a shared secret', rsa: 'an RSA key', ec: 'an EC key', okp: 'an Ed25519 key' }[family];
}

export const KTY: Record<Family, string> = { hmac: 'oct', rsa: 'RSA', ec: 'EC', okp: 'OKP' };

/** Only the public members, so a pasted private JWK can't be used to sign anything. */
function publicJwk(jwk: Jwk, alg: string, spec: AlgSpec): { jwk: JsonWebKey; spec: AlgSpec } {
	if (jwk.kty !== KTY[spec.family]) {
		throw new KeyError(`This JWK is kty “${jwk.kty}”, but ${alg} needs kty “${KTY[spec.family]}”.`);
	}
	if (jwk.alg && jwk.alg !== alg) throw new KeyError(`The key is for ${jwk.alg}, but the token says ${alg}.`);
	if (spec.family === 'rsa') return { jwk: { kty: 'RSA', n: jwk.n, e: jwk.e }, spec };
	if (spec.family === 'ec') {
		if (jwk.crv !== spec.curve)
			throw new KeyError(`This is a ${jwk.crv} key, but ${alg} needs ${spec.curve}.`);
		return { jwk: { kty: 'EC', crv: jwk.crv, x: jwk.x, y: jwk.y }, spec };
	}
	if (jwk.crv === 'Ed448') {
		return {
			jwk: { kty: 'OKP', crv: 'Ed448', x: jwk.x },
			spec: { ...spec, importParams: { name: 'Ed448' }, verifyParams: { name: 'Ed448' } },
		};
	}
	if (jwk.crv !== 'Ed25519') throw new KeyError(`This OKP key uses ${jwk.crv}; EdDSA tokens need Ed25519.`);
	return { jwk: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, spec };
}

async function importPublic(
	candidate: KeyCandidate,
	alg: string,
	spec: AlgSpec,
): Promise<{ key: CryptoKey; spec: AlgSpec }> {
	if (candidate.jwk) {
		const { jwk, spec: used } = publicJwk(candidate.jwk, alg, spec);
		return {
			key: await crypto.subtle.importKey('jwk', jwk, used.importParams, false, ['verify']),
			spec: used,
		};
	}
	if (candidate.spki) {
		const used = checkAlgorithm(child(parseDer(candidate.spki), 0, TAG.SEQUENCE), alg, spec);
		return {
			key: await crypto.subtle.importKey('spki', candidate.spki as BufferSource, used.importParams, false, [
				'verify',
			]),
			spec: used,
		};
	}
	// A private key: import it, export its public members, and verify with those.
	const pkcs8 = candidate.pkcs8!;
	const used = checkAlgorithm(child(parseDer(pkcs8), 1, TAG.SEQUENCE), alg, spec);
	const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8 as BufferSource, used.importParams, true, [
		'sign',
	]);
	const exported = (await crypto.subtle.exportKey('jwk', privateKey)) as Jwk;
	const { jwk } = publicJwk({ ...exported, alg: undefined }, alg, used);
	return { key: await crypto.subtle.importKey('jwk', jwk, used.importParams, false, ['verify']), spec: used };
}

export function secretBytes(text: string, encoding: SecretEncoding): Uint8Array {
	// A trailing line break is almost always from copying, not part of the secret.
	const secret = text.replace(/\r?\n$/, '');
	if (encoding === 'utf8') return new TextEncoder().encode(secret);
	try {
		return base64ToBytes(secret.trim());
	} catch {
		throw new KeyError(
			'The secret is not valid base64. Switch the secret format to UTF-8 text if it is plain text.',
		);
	}
}

// ---------------------------------------------------------------------------------------------
// Verify

const INVALID =
	'The signature does not match. The token was changed after signing, or it was signed with a different key or secret.';

/** Verify a JWT's signature. `key` is an HMAC secret, or a public key as PEM, certificate, JWK or JWKS. */
export async function verifyJwt(
	token: string,
	key: string,
	encoding: SecretEncoding = 'utf8',
): Promise<VerifyResult> {
	let jwt: ReturnType<typeof decodeJwt>;
	try {
		jwt = decodeJwt(token);
	} catch (err) {
		return { status: 'error', message: err instanceof Error ? err.message : String(err) };
	}
	const alg = jwt.header.alg;
	if (typeof alg !== 'string' || alg === '')
		return { status: 'error', message: 'The header has no "alg", so there is nothing to verify against.' };
	if (alg.toLowerCase() === 'none') {
		return {
			status: 'invalid',
			message: 'This token is unsigned (alg “none”). Anyone can create one like it, so never trust it.',
		};
	}
	const spec = ALGORITHMS[alg];
	if (!spec) {
		const reason =
			alg === 'ES256K' ? 'browsers cannot verify secp256k1 signatures' : 'this algorithm is not supported';
		return { status: 'unsupported', message: `Can't verify ${alg}: ${reason}.` };
	}
	if (jwt.signature === '') return { status: 'invalid', message: 'The token has no signature.' };
	if (key.trim() === '') {
		return {
			status: 'error',
			message:
				spec.family === 'hmac'
					? 'Enter the secret to verify the signature.'
					: 'Enter the public key to verify the signature.',
		};
	}

	const data = new TextEncoder().encode(jwt.signingInput);
	let signature: Uint8Array;
	try {
		signature = base64ToBytes(jwt.signature);
	} catch {
		return { status: 'invalid', message: 'The signature is not valid base64url.' };
	}

	try {
		if (spec.family === 'hmac') {
			const trimmed = key.trim();
			let bytes: Uint8Array;
			let describe = 'the secret';
			if (trimmed.startsWith('-----BEGIN') || /^\{[\s\S]*"kty"\s*:\s*"(?:RSA|EC|OKP)"/.test(trimmed)) {
				return {
					status: 'error',
					message: `${alg} tokens are signed with a shared secret, not a public key. Accepting a public key as an HMAC secret is a known way to forge tokens.`,
				};
			}
			if (trimmed.startsWith('{')) {
				const [candidate] = jwkCandidates(parseJson(trimmed), jwt.header.kid).filter(
					(c) => c.jwk?.kty === 'oct',
				);
				if (!candidate?.jwk?.k) throw new KeyError('The JWK has no "k" (the secret).');
				bytes = base64ToBytes(candidate.jwk.k);
				describe = candidate.describe;
			} else {
				bytes = secretBytes(key, encoding);
			}
			if (bytes.length === 0) throw new KeyError('The secret is empty.');
			const cryptoKey = await crypto.subtle.importKey(
				'raw',
				bytes as BufferSource,
				spec.importParams,
				false,
				['verify'],
			);
			const ok = await crypto.subtle.verify(spec.verifyParams, cryptoKey, signature as BufferSource, data);
			if (!ok) return { status: 'invalid', message: INVALID };
			const short = bytes.length * 8 < Number(alg.slice(2));
			return {
				status: 'valid',
				message: `Signature verified with ${describe}.`,
				warning: short
					? `The secret is only ${bytes.length * 8} bits; ${alg} should use at least ${alg.slice(2)}.`
					: undefined,
			};
		}

		if (spec.signatureLength && signature.length !== spec.signatureLength) {
			return {
				status: 'invalid',
				message: `The signature is ${signature.length} bytes, but ${alg} signatures are ${spec.signatureLength} bytes.`,
			};
		}
		const { candidates, warning } = keyCandidates(key, jwt.header.kid);
		let lastError: unknown;
		let tried = 0;
		for (const candidate of candidates) {
			let imported: Awaited<ReturnType<typeof importPublic>>;
			try {
				imported = await importPublic(candidate, alg, spec);
			} catch (err) {
				lastError = err;
				continue;
			}
			tried++;
			const ok = await crypto.subtle.verify(
				imported.spec.verifyParams,
				imported.key,
				signature as BufferSource,
				data,
			);
			if (ok) return { status: 'valid', message: `Signature verified with ${candidate.describe}.`, warning };
		}
		if (tried === 0) throw lastError;
		return {
			status: 'invalid',
			message: candidates.length > 1 ? `${INVALID} None of the ${candidates.length} keys matched.` : INVALID,
			warning,
		};
	} catch (err) {
		if (err instanceof KeyError) return { status: 'error', message: err.message };
		if (err instanceof Error && err.name === 'NotSupportedError') {
			return { status: 'unsupported', message: `This browser can't verify ${alg} signatures.` };
		}
		const reason = err instanceof Error ? err.message : String(err);
		return { status: 'error', message: `Could not use this key: ${reason}` };
	}
}
