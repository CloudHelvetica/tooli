import type { APIRoute } from 'astro';
import { manifestAccept } from '~/lib/accepts';
import { tools } from '~/lib/registry';
import { url } from '~/lib/url';
import { SITE } from '~/site';

/**
 * The web app manifest: makes Tooli installable, adds it to "Open with" for the files its
 * tools take (Chrome and Edge on desktop) and to the share sheet (Android).
 */
export const GET: APIRoute = () => {
	const accept = manifestAccept(tools.flatMap((tool) => (tool.accepts ? [tool.accepts] : [])));
	// A share target that took application/octet-stream would show up for almost every file.
	const shareAccept = [
		...Object.keys(accept).filter((type) => type !== 'application/octet-stream'),
		...Object.values(accept).flat(),
	];
	const manifest = {
		id: url('/'),
		name: SITE.name,
		short_name: SITE.name,
		description: SITE.description,
		start_url: url('/'),
		scope: url('/'),
		display: 'standalone',
		background_color: '#ffffff',
		theme_color: '#5b5bd6',
		icons: [
			{ src: url('/icon-192.png'), sizes: '192x192', type: 'image/png' },
			{ src: url('/icon-512.png'), sizes: '512x512', type: 'image/png' },
			{ src: url('/icon-maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
			{ src: url('/favicon.svg'), sizes: 'any', type: 'image/svg+xml' },
		],
		file_handlers: [{ action: url('/open'), accept }],
		share_target: {
			action: url('/open'),
			method: 'POST',
			enctype: 'multipart/form-data',
			params: { files: [{ name: 'files', accept: shareAccept }] },
		},
	};
	return new Response(JSON.stringify(manifest, null, '\t'), {
		headers: { 'content-type': 'application/manifest+json' },
	});
};
