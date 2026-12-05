import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'JWT Decoder',
	description:
		'Decode a JSON Web Token to inspect its header, claims and expiry — the signature is not verified.',
	icon: 'key-round',
	category: 'crypto',
	keywords: ['json web token', 'jws', 'bearer', 'oauth', 'oidc', 'claims', 'exp', 'token'],
});
