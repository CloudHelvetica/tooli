import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'UUID & ID Generator',
	description: 'Generate UUID v4, time-ordered UUID v7, ULID and Nano ID identifiers in bulk.',
	icon: 'fingerprint',
	category: 'generators',
	keywords: ['uuid', 'guid', 'uuidv4', 'uuidv7', 'ulid', 'nanoid', 'unique id', 'rfc 9562', 'random'],
});
