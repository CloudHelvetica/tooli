import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'OCR: Image & PDF to Text',
	description:
		'Read the text in scans, photos and screenshots, and make scanned PDFs searchable — with text recognition that runs on your device.',
	icon: 'scan-text',
	category: 'documents',
	also: ['pdf'],
	accepts: ['image/*', '.heic', '.heif', 'application/pdf', '.pdf'],
	multiple: true,
	keywords: [
		'ocr',
		'text recognition',
		'optical character recognition',
		'image to text',
		'picture to text',
		'photo to text',
		'screenshot to text',
		'scan to text',
		'jpg to text',
		'png to text',
		'searchable pdf',
		'ocr pdf',
		'scanned pdf',
		'extract text from image',
		'copy text from image',
		'tesseract',
	],
	credits: [
		{ name: 'Tesseract', url: 'https://github.com/tesseract-ocr/tesseract' },
		{ name: 'tesseract.js', url: 'https://github.com/naptha/tesseract.js' },
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
		{ name: 'heic-to (libheif)', url: 'https://github.com/hoppergee/heic-to' },
	],
});
