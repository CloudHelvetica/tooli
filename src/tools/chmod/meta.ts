import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'chmod Calculator',
	description:
		'Work out Unix file permissions: tick boxes or type 755, rwxr-xr-x or u+x, and get the octal, symbolic and chmod command.',
	icon: 'lock-keyhole',
	category: 'web',
	keywords: [
		'chmod',
		'permissions',
		'unix',
		'linux',
		'octal',
		'rwx',
		'755',
		'644',
		'setuid',
		'sticky bit',
		'umask',
	],
});
