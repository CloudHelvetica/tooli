import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'QR Code Generator',
	description: 'Turn any text or URL into a QR code and download it as SVG or PNG.',
	icon: 'qr-code',
	category: 'productivity',
	also: ['generators'],
	keywords: ['qr', 'qrcode', 'barcode', '2d code', 'svg', 'png', 'link'],
	credits: [{ name: 'uqr', url: 'https://github.com/unjs/uqr' }],
});
