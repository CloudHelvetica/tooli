import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Infrastructure Visualiser',
	description:
		'See a docker-compose file, Kubernetes manifests or a GitHub Actions workflow as a diagram of how the parts connect, with a review that flags broken references, risky settings and secrets left in the file.',
	icon: 'waypoints',
	category: 'web',
	also: ['security'],
	accepts: ['.yaml', '.yml', 'application/yaml'],
	multiple: true,
	keywords: [
		'docker compose',
		'docker-compose',
		'kubernetes',
		'k8s',
		'manifest',
		'github actions',
		'workflow',
		'ci',
		'diagram',
		'visualize',
		'architecture',
		'lint',
		'yaml',
		'deployment',
		'ingress',
		'helm',
		'devops',
	],
	credits: [{ name: 'Mermaid', url: 'https://github.com/mermaid-js/mermaid' }],
});
