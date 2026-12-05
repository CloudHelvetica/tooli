import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'DNS Lookup',
	description: 'Look up A, AAAA, MX, TXT and other DNS records over HTTPS.',
	icon: 'network',
	category: 'web',
	keywords: ['dig', 'nslookup', 'doh', 'nameserver', 'mx', 'txt', 'cname', 'records', 'resolve'],
	network: 'Queries are sent to the DNS resolver you pick (Cloudflare or Google)',
});
