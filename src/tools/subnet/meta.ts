import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Subnet Calculator',
	description:
		'Work out the network, broadcast, host range and masks of an IPv4 subnet, and split it into smaller subnets.',
	icon: 'network',
	category: 'web',
	keywords: [
		'cidr',
		'ipv4',
		'ip',
		'netmask',
		'subnet mask',
		'wildcard',
		'broadcast',
		'network address',
		'vlsm',
	],
});
