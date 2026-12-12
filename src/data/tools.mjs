// Single source of truth for every tool on the site.
// The home page grid, search keywords and each tool page's <title>/<meta description> are built from this list.
// Icons: https://icon-sets.iconify.design/
export const TOOLS = [
	{
		slug: 'json',
		title: 'JSON Formatter',
		description: 'Validate and format JSON data with a click of a button',
		icon: 'mdi:code-json',
		category: 'Data formats',
		keywords: ['pretty print', 'validate', 'beautify', 'tree'],
	},
	{
		slug: 'json-xml-converter',
		title: 'JSON-XML Converter',
		description: 'Convert data between JSON and XML formats',
		icon: 'carbon:xml',
		category: 'Data formats',
		keywords: ['xml', 'convert'],
	},
	{
		slug: 'base64',
		title: 'Base64',
		description: 'Encode and decode between Base64 and plain-text',
		icon: 'ri:a-b',
		category: 'Encoding',
		keywords: ['encode', 'decode', 'atob', 'btoa'],
	},
	{
		slug: 'url-percent-encoding',
		title: 'URL Encoding',
		description: 'Encode and decode between URL (percent) encoded and plain-text',
		icon: 'mdi:file-percent-outline',
		category: 'Encoding',
		keywords: ['percent', 'uri', 'encodeURIComponent', 'query string'],
	},
	{
		slug: 'jwt',
		title: 'JWT Decoder',
		description: 'Decode JSON Web Tokens and inspect their header, claims and expiry',
		icon: 'mdi:key-chain-variant',
		category: 'Encoding',
		keywords: ['json web token', 'bearer', 'claims', 'oauth', 'auth'],
	},
	{
		slug: 'hash',
		title: 'Hashing',
		description: 'Hash your payload using MD5, SHA-1, SHA-2 and SHA-3 algorithms',
		icon: 'mdi:function-variant',
		category: 'Security',
		keywords: ['md5', 'sha1', 'sha256', 'sha512', 'sha3', 'digest', 'checksum'],
	},
	{
		slug: 'password',
		title: 'Password Generator',
		description: 'Generate strong random passwords and secrets with entropy estimates',
		icon: 'mdi:form-textbox-password',
		category: 'Security',
		keywords: ['secret', 'random', 'token', 'passphrase', 'api key'],
	},
	{
		slug: 'uuid',
		title: 'UUID Generator',
		description: 'Generate random version 4 UUIDs (GUIDs) in bulk',
		icon: 'mdi:identifier',
		category: 'Generators',
		keywords: ['guid', 'unique id', 'v4', 'random'],
	},
	{
		slug: 'timestamp',
		title: 'Timestamp Converter',
		description: 'Convert between Unix epoch timestamps and human-readable dates',
		icon: 'mdi:clock-outline',
		category: 'Converters',
		keywords: ['unix', 'epoch', 'date', 'time', 'iso 8601', 'utc'],
	},
	{
		slug: 'number-base',
		title: 'Number Base Converter',
		description: 'Convert numbers between binary, octal, decimal and hexadecimal',
		icon: 'mdi:numeric',
		category: 'Converters',
		keywords: ['binary', 'hex', 'octal', 'decimal', 'radix'],
	},
	{
		slug: 'color',
		title: 'Color Converter',
		description: 'Convert colors between HEX, RGB and HSL with a live preview',
		icon: 'mdi:palette-outline',
		category: 'Converters',
		keywords: ['colour', 'hex', 'rgb', 'hsl', 'css'],
	},
	{
		slug: 'case-converter',
		title: 'Case Converter',
		description: 'Convert text between camelCase, snake_case, kebab-case and more',
		icon: 'mdi:format-letter-case',
		category: 'Text',
		keywords: ['camel', 'snake', 'kebab', 'pascal', 'upper', 'lower', 'title'],
	},
	{
		slug: 'character_counter',
		title: 'Character Counter',
		description: 'Count characters, words, lines and estimate reading time',
		icon: 'carbon:string-text',
		category: 'Text',
		keywords: ['word count', 'length', 'string', 'statistics'],
	},
	{
		slug: 'regex',
		title: 'Regex Tester',
		description: 'Test JavaScript regular expressions with live match highlighting',
		icon: 'mdi:regex',
		category: 'Text',
		keywords: ['regular expression', 'pattern', 'match', 'replace'],
	},
	{
		slug: 'dns',
		title: 'DNS Query',
		description: 'Look up DNS records for a public fully-qualified domain name',
		icon: 'eos-icons:dns',
		category: 'Network',
		keywords: ['domain', 'a record', 'mx', 'txt', 'cname', 'doh'],
	},
];

export const getTool = (slug) => {
	const tool = TOOLS.find((t) => t.slug === slug);
	if (!tool) throw new Error(`Unknown tool slug: ${slug}`);
	return tool;
};
