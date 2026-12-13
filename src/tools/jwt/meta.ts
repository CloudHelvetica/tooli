import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'JWT Decoder & Verifier',
	description:
		'Decode a JSON Web Token to inspect its header, claims and expiry, and verify its signature with a secret, public key, certificate or JWKS.',
	icon: 'key-round',
	category: 'crypto',
	keywords: [
		'json web token',
		'jws',
		'bearer',
		'oauth',
		'oidc',
		'claims',
		'exp',
		'token',
		'verify',
		'signature',
		'jwks',
		'jwk',
		'hs256',
		'rs256',
		'es256',
		'eddsa',
	],
});
