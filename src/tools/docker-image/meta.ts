import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Docker Image Explorer',
	description:
		'Open a saved container image to see what each layer added, browse and extract its files, and find wasted space, baked-in secrets and files that were deleted but are still inside.',
	icon: 'container',
	category: 'data',
	also: ['security'],
	accepts: ['.tar', 'application/x-tar', '.tar.gz', '.tgz'],
	keywords: [
		'docker',
		'container',
		'image',
		'layers',
		'docker save',
		'oci',
		'podman',
		'dive',
		'dockerfile',
		'docker history',
		'image size',
		'whiteout',
		'secrets',
		'kubernetes',
	],
});
