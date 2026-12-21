import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'OpenAPI Viewer',
	description:
		'Turn an OpenAPI or Swagger file into readable API docs: every endpoint with its parameters, request and response examples, and ready-to-copy cURL, JavaScript, Python and Go.',
	icon: 'book-open-text',
	category: 'web',
	accepts: ['.json', '.yaml', '.yml', 'application/json', 'application/yaml'],
	keywords: [
		'openapi',
		'swagger',
		'api docs',
		'api documentation',
		'rest',
		'endpoints',
		'curl',
		'swagger ui',
		'redoc',
		'schema',
		'postman',
		'api reference',
		'yaml',
		'json',
	],
});
