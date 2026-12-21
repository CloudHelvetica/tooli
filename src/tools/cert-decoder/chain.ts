/** Puts certificates in order from server to root, and rates their keys and signatures. */
import { issuedBy, KEY_ALGORITHMS, validity, type Certificate, type PublicKeyInfo } from './logic';

export type Rating = 'strong' | 'fine' | 'weak' | 'unknown';

export interface Strength {
	rating: Rating;
	text: string;
}

/**
 * How well a key holds up, after NIST SP 800-57 and the CA/Browser Forum's Baseline Requirements
 * (RSA of at least 2048 bits; P-256, P-384 or P-521).
 */
export function keyStrength(key: PublicKeyInfo): Strength {
	const bits = key.bits ?? 0;
	switch (key.oid) {
		case KEY_ALGORITHMS.RSA:
		case KEY_ALGORITHMS.RSA_PSS:
			if (bits < 2048)
				return { rating: 'weak', text: `Weak: ${bits}-bit RSA. Browsers and CAs require at least 2048.` };
			if (bits < 3072) return { rating: 'fine', text: 'Fine: about 112-bit security, the usual minimum.' };
			return { rating: 'strong', text: `Strong: about ${bits < 7680 ? 128 : 192}-bit security or more.` };
		case KEY_ALGORITHMS.EC:
			if (!bits) return { rating: 'unknown', text: 'Unknown curve.' };
			if (bits < 256)
				return { rating: 'weak', text: `Weak: a ${bits}-bit curve. Browsers require P-256 or larger.` };
			return {
				rating: 'strong',
				text: `Strong: about ${bits === 521 ? 256 : bits / 2}-bit security.${/^P-/.test(key.curve ?? '') ? '' : ' Browsers do not support this curve.'}`,
			};
		case KEY_ALGORITHMS.ED25519:
		case KEY_ALGORITHMS.X25519:
			return { rating: 'strong', text: 'Strong: about 128-bit security.' };
		case KEY_ALGORITHMS.ED448:
		case KEY_ALGORITHMS.X448:
			return { rating: 'strong', text: 'Strong: about 224-bit security.' };
		case KEY_ALGORITHMS.DSA:
			return { rating: 'weak', text: 'Obsolete: browsers no longer accept DSA keys.' };
		default:
			if (key.description.startsWith('ML-DSA'))
				return { rating: 'strong', text: 'Strong, also against quantum computers.' };
			return { rating: 'unknown', text: 'Tooli does not know this kind of key.' };
	}
}

/** MD5 and SHA-1 signatures can be forged. On a self-signed root nobody relies on the signature. */
export function weakSignature(cert: Certificate): boolean {
	return !cert.selfIssued && /MD5|SHA-1\b/.test(cert.signatureAlgorithm);
}

export interface Chain {
	/** From the certificate nobody else here was issued by, up to the last issuer found. */
	certificates: Certificate[];
	/** Whether the last one is self-signed (a root), or its issuer is missing. */
	complete: boolean;
}

/** Group certificates into chains. A CA shared by several certificates appears in each chain. */
export function buildChains(certificates: Certificate[]): Chain[] {
	const seen = new Set<string>();
	const unique = certificates.filter((cert) => {
		const id = cert.fingerprints.sha256;
		return !seen.has(id) && seen.add(id);
	});
	const issuerOf = (cert: Certificate) =>
		cert.selfIssued ? undefined : unique.find((other) => other !== cert && issuedBy(cert, other));
	const issuers = new Set(unique.map(issuerOf));
	const leaves = unique.filter((cert) => !issuers.has(cert));
	const follow = (leaf: Certificate): Chain => {
		const path = [leaf];
		for (let next = issuerOf(leaf); next && !path.includes(next); next = issuerOf(next)) path.push(next);
		return { certificates: path, complete: path.at(-1)!.selfIssued };
	};
	const chains = leaves.map(follow);
	// Certificates that only point at each other in a circle have no leaf: show them on their own.
	const placed = new Set(chains.flatMap((chain) => chain.certificates));
	for (const cert of unique) if (!placed.has(cert)) chains.push({ certificates: [cert], complete: false });
	return chains;
}

export function role(cert: Certificate): string {
	if (!cert.extensions.basicConstraints?.ca)
		return cert.selfIssued ? 'Self-signed certificate' : 'Certificate';
	return cert.selfIssued ? 'Root CA' : 'Intermediate CA';
}

/** Things about a chain worth fixing, worst first. */
export function chainProblems(chain: Chain, input: Certificate[], now = Date.now()): string[] {
	const problems: string[] = [];
	const { certificates } = chain;
	const name = (cert: Certificate) => `#${input.indexOf(cert) + 1}`;
	for (const cert of certificates) {
		const { status } = validity(cert, now);
		if (status === 'expired') problems.push(`${name(cert)} has expired, which breaks the chain.`);
		if (status === 'not-yet-valid') problems.push(`${name(cert)} is not valid yet.`);
		if (keyStrength(cert.publicKey).rating === 'weak') problems.push(`${name(cert)} has a weak key.`);
		if (weakSignature(cert))
			problems.push(
				`${name(cert)} is signed with ${cert.signatureAlgorithm.replace(/ \(.*/, '')}, which can be forged.`,
			);
	}
	certificates.slice(1).forEach((issuer, i) => {
		const cert = certificates[i]!;
		if (!issuer.extensions.basicConstraints?.ca)
			problems.push(`${name(issuer)} issued ${name(cert)} but is not marked as a CA, so browsers reject it.`);
		const limit = issuer.extensions.basicConstraints?.pathLength;
		const below = certificates.slice(1, i + 1).filter((c) => !c.selfIssued).length;
		if (limit !== undefined && below > limit)
			problems.push(
				`${name(issuer)} allows ${limit} CAs below it, but there ${below === 1 ? 'is' : 'are'} ${below}.`,
			);
		if (issuer.notAfter < cert.notAfter && validity(issuer, now).status !== 'expired')
			problems.push(`${name(issuer)} expires before ${name(cert)}, which it issued.`);
	});
	const last = certificates.at(-1)!;
	if (!chain.complete && !last.extensions.basicConstraints?.ca)
		problems.push('The intermediate certificate is missing. Servers must send it along with their own.');
	const order = certificates.map((cert) => input.indexOf(cert));
	if (order.some((position, i) => i > 0 && position < order[i - 1]!))
		problems.push(
			'The file is out of order. Servers should send their own certificate first, then its issuers.',
		);
	return problems;
}

/** The certificate in a chain that stops working first. */
export function firstToExpire(chain: Chain): Certificate {
	return chain.certificates.reduce((first, cert) => (cert.notAfter < first.notAfter ? cert : first));
}
