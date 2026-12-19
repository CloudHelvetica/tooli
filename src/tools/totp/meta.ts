import { defineTool } from '~/lib/tool';

export default defineTool({
	title: '2FA Code Generator',
	description:
		'Get live two-factor codes (TOTP and HOTP) from a setup key, otpauth:// link or QR code, or create a new 2FA secret — all on your device.',
	icon: 'timer',
	category: 'security',
	keywords: [
		'totp',
		'hotp',
		'2fa',
		'mfa',
		'two-factor',
		'one-time password',
		'otp',
		'authenticator',
		'google authenticator',
		'otpauth',
		'setup key',
		'qr code',
		'rfc 6238',
		'rfc 4226',
		'backup codes',
	],
	credits: [
		{ name: '@noble/hashes', url: 'https://github.com/paulmillr/noble-hashes' },
		{ name: 'jsQR', url: 'https://github.com/cozmo/jsQR' },
		{ name: 'uqr', url: 'https://github.com/unjs/uqr' },
	],
});
