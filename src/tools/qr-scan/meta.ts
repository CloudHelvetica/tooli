import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'QR & Barcode Scanner',
	description:
		'Read QR codes and barcodes with your camera or from a screenshot or photo, and see what they hold — links, Wi-Fi logins, contacts — before you open them.',
	icon: 'scan-line',
	category: 'productivity',
	keywords: [
		'qr',
		'qr code',
		'reader',
		'scan',
		'barcode',
		'ean',
		'upc',
		'code 128',
		'camera',
		'wifi',
		'vcard',
	],
	accepts: ['image/*'],
	multiple: true,
	credits: [{ name: 'jsQR', url: 'https://github.com/cozmo/jsQR' }],
});
