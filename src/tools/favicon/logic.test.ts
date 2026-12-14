import { deflateSync, inflateSync } from 'node:zlib';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import { concatBytes, crc32 } from '~/lib/zip';
import {
	basePath,
	buildIco,
	cornerRadius,
	halvingSteps,
	htmlSnippet,
	iconLayout,
	iconText,
	imageSvg,
	nestSvg,
	normalizeColor,
	placeImage,
	placeText,
	PNG_OUTPUTS,
	pngSize,
	SAFE_ZONE_RADIUS,
	sourceWarning,
	svgBox,
	textSvg,
	webManifest,
	type IconStyle,
	type SiteInfo,
} from './logic';

// ----- A minimal PNG encoder, so the ICO tests use real images -----

function chunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	const typeAndData = concatBytes([new TextEncoder().encode(type), data]);
	out.set(typeAndData, 4);
	view.setUint32(8 + data.length, crc32(typeAndData));
	return out;
}

/** An RGBA PNG filled with one colour. */
function makePng(width: number, height: number, rgba = [91, 91, 214, 255]): Uint8Array {
	const header = new Uint8Array(13);
	const view = new DataView(header.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, no interlace
	const rows = new Uint8Array(height * (1 + width * 4));
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) rows.set(rgba, y * (1 + width * 4) + 1 + x * 4);
	return concatBytes([
		new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(rows)),
		chunk('IEND', new Uint8Array()),
	]);
}

/** Read an ICO back with an independent parser. */
function readIco(ico: Uint8Array) {
	const view = new DataView(ico.buffer, ico.byteOffset, ico.byteLength);
	const count = view.getUint16(4, true);
	return Array.from({ length: count }, (_, i) => {
		const at = 6 + 16 * i;
		const size = view.getUint32(at + 8, true);
		const offset = view.getUint32(at + 12, true);
		return {
			width: ico[at]! || 256,
			height: ico[at + 1]! || 256,
			bpp: view.getUint16(at + 6, true),
			image: ico.subarray(offset, offset + size),
		};
	});
}

const style = (changes: Partial<IconStyle> = {}): IconStyle => ({
	shape: 'rounded',
	radius: 0.2,
	background: '#5b5bd6',
	padding: 0.1,
	...changes,
});

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
const parse = (svg: string) => {
	expect(XMLValidator.validate(svg)).toBe(true);
	return parser.parse(svg);
};

describe('outputs', () => {
	it('lists the PNG files at their sizes', () => {
		expect(PNG_OUTPUTS.map((o) => `${o.name} ${o.size}`)).toEqual([
			'favicon-16x16.png 16',
			'favicon-32x32.png 32',
			'apple-touch-icon.png 180',
			'android-chrome-192x192.png 192',
			'android-chrome-512x512.png 512',
			'maskable-icon-512x512.png 512',
		]);
	});
});

describe('layout', () => {
	it('uses the shape, background and padding for favicons and Android icons', () => {
		expect(iconLayout(32, 'favicon', style())).toEqual({
			size: 32,
			background: '#5b5bd6',
			radius: 6.4,
			content: { x: 3.2, y: 3.2, width: 25.6, height: 25.6 },
		});
		expect(iconLayout(192, 'android', style({ shape: 'circle', background: null, padding: 0 }))).toEqual({
			size: 192,
			background: null,
			radius: 96,
			content: { x: 0, y: 0, width: 192, height: 192 },
		});
		expect(iconLayout(16, 'favicon', style({ shape: 'square' })).radius).toBe(0);
	});

	it('clamps the corner radius and padding', () => {
		expect(cornerRadius(style({ radius: 2 }), 100)).toBe(50);
		expect(cornerRadius(style({ radius: -1 }), 100)).toBe(0);
		expect(iconLayout(100, 'favicon', style({ padding: 0.9 })).content).toEqual({
			x: 40,
			y: 40,
			width: 20,
			height: 20,
		});
	});

	it("makes Apple's icon an opaque square", () => {
		const transparent = iconLayout(180, 'apple', style({ shape: 'circle', background: null }));
		expect(transparent.background).toBe('#ffffff');
		expect(transparent.radius).toBe(0);
		expect(transparent.content.width).toBe(144);
		expect(iconLayout(180, 'apple', style()).background).toBe('#5b5bd6');
	});

	it('keeps the maskable picture inside the safe zone', () => {
		const layout = iconLayout(512, 'maskable', style({ shape: 'circle', background: null, padding: 0 }));
		expect(layout.background).toBe('#ffffff');
		expect(layout.radius).toBe(0);
		const { x, y, width, height } = layout.content;
		expect(width).toBe(height);
		expect(x + width / 2).toBeCloseTo(256);
		// Every corner of the picture lies on (not outside) the circle of radius 0.4 × size.
		for (const [cx, cy] of [
			[x, y],
			[x + width, y],
			[x, y + height],
			[x + width, y + height],
		])
			expect(Math.hypot(cx! - 256, cy! - 256)).toBeCloseTo(SAFE_ZONE_RADIUS * 512, 6);
		expect(width).toBeCloseTo(289.63, 2);
		// The user's padding doesn't shrink it further: the safe zone already is the padding.
		expect(iconLayout(512, 'maskable', style({ padding: 0.4 })).content).toEqual(layout.content);
	});
});

describe('placing pictures', () => {
	const box = { x: 10, y: 10, width: 100, height: 100 };

	it('fits a whole picture in the centre', () => {
		expect(placeImage(400, 200, box, 'contain')).toEqual({
			sx: 0,
			sy: 0,
			sw: 400,
			sh: 200,
			dx: 10,
			dy: 35,
			dw: 100,
			dh: 50,
		});
		expect(placeImage(50, 100, box, 'contain')).toMatchObject({ dx: 35, dy: 10, dw: 50, dh: 100 });
	});

	it('crops a picture at its centre to fill the box', () => {
		expect(placeImage(400, 200, box, 'cover')).toEqual({
			sx: 100,
			sy: 0,
			sw: 200,
			sh: 200,
			dx: 10,
			dy: 10,
			dw: 100,
			dh: 100,
		});
		expect(placeImage(30, 90, box, 'cover')).toMatchObject({ sx: 0, sy: 30, sw: 30, sh: 30 });
	});

	it('refuses a picture with no size', () => {
		expect(() => placeImage(0, 10, box, 'contain')).toThrow('no size');
	});

	it('halves large pictures step by step down to the target', () => {
		expect(halvingSteps(4000, 3000, 16, 12)).toEqual([
			{ width: 2000, height: 1500 },
			{ width: 1000, height: 750 },
			{ width: 500, height: 375 },
			{ width: 250, height: 188 },
			{ width: 125, height: 94 },
			{ width: 63, height: 47 },
			{ width: 32, height: 24 },
			{ width: 16, height: 12 },
		]);
		expect(halvingSteps(40, 40, 32, 32)).toEqual([{ width: 32, height: 32 }]);
		expect(halvingSteps(16, 16, 512, 512)).toEqual([{ width: 512, height: 512 }]);
	});
});

describe('placing letters', () => {
	it('centres the inked outline and fills the box', () => {
		const metrics = { left: 5, right: 55, ascent: 70, descent: 0 };
		const box = { x: 0, y: 0, width: 100, height: 100 };
		const { fontSize, x, y } = placeText(metrics, box);
		const scale = fontSize / 100;
		expect(fontSize).toBeCloseTo(142.857, 3);
		const ink = { left: x - scale * 5, right: x + scale * 55, top: y - scale * 70, bottom: y };
		expect((ink.left + ink.right) / 2).toBeCloseTo(50);
		expect(ink.top).toBeCloseTo(0);
		expect(ink.bottom).toBeCloseTo(100);
	});

	it('handles ink that starts left of the origin and descends below the baseline', () => {
		const metrics = { left: -10, right: 90, ascent: 60, descent: 20 }; // 80 wide, 80 high
		const box = { x: 20, y: 20, width: 40, height: 40 };
		const { fontSize, x, y } = placeText(metrics, box);
		const scale = fontSize / 100;
		expect(scale).toBeCloseTo(0.5);
		// The ink fills the box exactly: left 20, right 60, top 20, bottom 60.
		expect(x - scale * -10).toBeCloseTo(20);
		expect(x + scale * 90).toBeCloseTo(60);
		expect(y - scale * 60).toBeCloseTo(20);
		expect(y + scale * 20).toBeCloseTo(60);
	});

	it('refuses characters with nothing to draw', () => {
		expect(() =>
			placeText({ left: 0, right: 0, ascent: 0, descent: 0 }, { x: 0, y: 0, width: 1, height: 1 }),
		).toThrow('nothing to draw');
	});

	it('takes up to three letters or emoji', () => {
		expect(iconText('  Ab ')).toBe('Ab');
		expect(iconText('👨‍👩‍👧')).toBe('👨‍👩‍👧'); // one character made of five code points
		expect(iconText('🇬🇧🇫🇷x')).toBe('🇬🇧🇫🇷x');
		expect(() => iconText('ABCD')).toThrow('up to 3');
		expect(() => iconText('🇬🇧🇫🇷🇩🇪🇮🇹')).toThrow('up to 3');
		expect(() => iconText('   ')).toThrow('Type a letter');
	});
});

describe('colours, paths and warnings', () => {
	it('normalises hex colours', () => {
		expect(normalizeColor('#ABC')).toBe('#aabbcc');
		expect(normalizeColor(' 5B5BD6 ')).toBe('#5b5bd6');
		expect(() => normalizeColor('red', 'Theme colour')).toThrow('Theme colour must be a hex colour');
		expect(() => normalizeColor('#12345')).toThrow();
	});

	it('normalises the folder the files are served from', () => {
		expect(basePath('')).toBe('/');
		expect(basePath('icons')).toBe('/icons/');
		expect(basePath('/static/icons/')).toBe('/static/icons/');
		expect(basePath('./')).toBe('./');
		expect(basePath('https://cdn.example.com/site')).toBe('https://cdn.example.com/site/');
		expect(() => basePath('my icons')).toThrow('spaces');
		expect(() => basePath('/a"><script>')).toThrow();
	});

	it('warns about small pictures but not SVGs', () => {
		expect(sourceWarning(256, 300, false)).toContain('256 × 300 px');
		expect(sourceWarning(512, 600, false)).toBe('');
		expect(sourceWarning(16, 16, true)).toBe('');
	});
});

describe('ICO', () => {
	it('reads the size of a PNG', () => {
		expect(pngSize(makePng(48, 20))).toEqual({ width: 48, height: 20 });
		expect(() => pngSize(new Uint8Array(30))).toThrow('Not a PNG');
	});

	it('writes the header, directory and images byte by byte', () => {
		const pngs = [makePng(16, 16), makePng(32, 32), makePng(48, 48)];
		const ico = buildIco(pngs);
		const [a, b, c] = pngs.map((p) => p.length) as [number, number, number];
		const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24];
		const entry = (size: number, length: number, offset: number) => [
			size,
			size,
			0,
			0,
			1,
			0,
			32,
			0,
			...le32(length),
			...le32(offset),
		];
		expect([...ico.subarray(0, 54)]).toEqual([
			0,
			0, // reserved
			1,
			0, // type 1: icon
			3,
			0, // three images
			...entry(16, a, 54),
			...entry(32, b, 54 + a),
			...entry(48, c, 54 + a + b),
		]);
		expect(ico.length).toBe(54 + a + b + c);
		expect(ico.subarray(54, 54 + a)).toEqual(pngs[0]);
		expect(ico.subarray(54 + a, 54 + a + b)).toEqual(pngs[1]);
		expect(ico.subarray(54 + a + b)).toEqual(pngs[2]);
	});

	it('round-trips through an independent reader', () => {
		const colours = [
			[255, 0, 0, 255],
			[0, 128, 0, 128],
			[0, 0, 255, 0],
		];
		const ico = buildIco([16, 32, 48].map((size, i) => makePng(size, size, colours[i])));
		const images = readIco(ico);
		expect(images.map((i) => [i.width, i.height, i.bpp])).toEqual([
			[16, 16, 32],
			[32, 32, 32],
			[48, 48, 32],
		]);
		images.forEach((image, i) => {
			// Each stored image is a complete PNG whose first pixel is the colour it was made with.
			expect(pngSize(image.image)).toEqual({ width: image.width, height: image.height });
			const idat = image.image.subarray(41, image.image.length - 12 - 4);
			const pixels = inflateSync(idat);
			expect([...pixels.subarray(1, 5)]).toEqual(colours[i]);
		});
	});

	it('writes 256 px as 0 and refuses bigger images', () => {
		const ico = buildIco([makePng(256, 256)]);
		expect([...ico.subarray(6, 8)]).toEqual([0, 0]);
		expect(readIco(ico)[0]).toMatchObject({ width: 256, height: 256 });
		expect(() => buildIco([makePng(257, 16)])).toThrow('between 1 and 256');
		expect(() => buildIco([])).toThrow('1 to 255');
		expect(() => buildIco([new Uint8Array(40)])).toThrow('Not a PNG');
	});
});

describe('favicon.svg', () => {
	it('draws letters on the background shape, escaped', () => {
		const layout = iconLayout(64, 'favicon', style({ shape: 'circle' }));
		const svg = textSvg(
			layout,
			'<&>',
			{ fontSize: 40, x: 10.123, y: 50 },
			{ stack: 'Georgia, "Times New Roman", serif', weight: 700, color: '#ffffff' },
		);
		const doc = parse(svg).svg;
		expect(doc.viewBox).toBe('0 0 64 64');
		expect(doc.clipPath.circle).toMatchObject({ cx: '32', cy: '32', r: '32' });
		expect(doc.circle).toMatchObject({ r: '32', fill: '#5b5bd6' });
		expect(doc.g['clip-path']).toBe('url(#favicon-shape)');
		expect(doc.g.text).toMatchObject({
			'#text': '<&>', // escaped in the file, decoded by the parser
			x: '10.12',
			'font-family': 'Georgia, "Times New Roman", serif',
			'font-weight': '700',
			fill: '#ffffff',
		});
		expect(svg).toContain('font-family="Georgia, &quot;Times New Roman&quot;, serif"');
		expect(svg).toContain('>&lt;&amp;&gt;</text>');
	});

	it('leaves out the background when it is transparent and the clip when square', () => {
		const svg = textSvg(
			iconLayout(64, 'favicon', style({ shape: 'square', background: null })),
			'A',
			{ fontSize: 40, x: 10, y: 50 },
			{ stack: 'serif', weight: 400, color: '#000000' },
		);
		expect(svg).toBe(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><text x="10" y="50" font-family="serif" font-size="40" font-weight="400" fill="#000000">A</text></svg>\n',
		);
	});

	it('reads the size of an SVG from its viewBox or its width and height', () => {
		expect(svgBox('<svg viewBox="-5 0,20 10"/>')).toEqual({ minX: -5, minY: 0, width: 20, height: 10 });
		expect(svgBox('<svg width="48px" height=\'24\'></svg>')).toEqual({
			minX: 0,
			minY: 0,
			width: 48,
			height: 24,
		});
		expect(() => svgBox('<svg width="100%" height="100%"></svg>')).toThrow('has no size');
		expect(() => svgBox('<html></html>')).toThrow('<svg>');
	});

	it('nests an SVG picture in the box, keeping its namespaces and content', () => {
		const source = `<?xml version="1.0"?>
<!-- made by hand -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="100" style="width: 200px; color: red" class='logo'>
<defs><svg id="inner" viewBox="0 0 1 1"><rect width="1" height="1"/></svg></defs>
<use xlink:href="#inner" width="100" height="100"/>
</svg>`;
		const nested = nestSvg(source, { x: 8, y: 8, width: 48, height: 48 }, 'contain');
		expect(
			nested.startsWith(
				'<svg x="8" y="8" width="48" height="48" viewBox="0 0 200 100" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" class="logo" style=" color: red">',
			),
		).toBe(true);
		expect(nested).toContain('<use xlink:href="#inner"');
		expect(nested).toContain('<rect width="1" height="1"/></svg></defs>');
		expect(nested.endsWith('height="100"/>\n</svg>')).toBe(true);
		expect(nestSvg('<svg viewBox="0 0 4 4"/>', { x: 0, y: 0, width: 4, height: 4 }, 'cover')).toBe(
			'<svg x="0" y="0" width="4" height="4" viewBox="0 0 4 4" preserveAspectRatio="xMidYMid slice"/>',
		);
		expect(() => nestSvg('<svg viewBox="0 0 4 4"><g>', { x: 0, y: 0, width: 4, height: 4 }, 'cover')).toThrow(
			'closing',
		);
	});

	it('makes a valid favicon.svg from an SVG picture, clipped to the shape', () => {
		const layout = iconLayout(32, 'favicon', style({ shape: 'rounded', radius: 0.25 }));
		const svg = imageSvg(
			layout,
			'<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="#f00"/></svg>',
			'cover',
		);
		const doc = parse(svg).svg;
		expect(doc.clipPath.rect).toMatchObject({ width: '32', height: '32', rx: '8' });
		expect(doc.rect).toMatchObject({ rx: '8', fill: '#5b5bd6' });
		expect(doc.g.svg).toMatchObject({ x: '3.2', width: '25.6', viewBox: '0 0 10 10' });
		expect(doc.g.svg.circle).toMatchObject({ r: '5', fill: '#f00' });
	});
});

describe('manifest and HTML', () => {
	const site: SiteInfo = {
		name: 'My Site & Co',
		shortName: '',
		themeColor: '#5b5bd6',
		backgroundColor: '#ffffff',
		path: '/icons/',
	};

	it('writes site.webmanifest with the Android and maskable icons', () => {
		const manifest = JSON.parse(webManifest(site));
		expect(manifest).toEqual({
			name: 'My Site & Co',
			short_name: 'My Site & Co',
			icons: [
				{ src: '/icons/android-chrome-192x192.png', sizes: '192x192', type: 'image/png' },
				{ src: '/icons/android-chrome-512x512.png', sizes: '512x512', type: 'image/png' },
				{ src: '/icons/maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
			],
			theme_color: '#5b5bd6',
			background_color: '#ffffff',
			display: 'standalone',
		});
		const unnamed = JSON.parse(webManifest({ ...site, name: ' ', shortName: '' }));
		expect(unnamed).not.toHaveProperty('name');
		expect(unnamed).not.toHaveProperty('short_name');
		expect(JSON.parse(webManifest({ ...site, shortName: 'Mine' })).short_name).toBe('Mine');
	});

	it('writes the HTML tags, with favicon.svg only when there is one', () => {
		expect(htmlSnippet(site, true)).toBe(
			[
				'<link rel="icon" href="/icons/favicon.ico" sizes="16x16 32x32 48x48">',
				'<link rel="icon" href="/icons/favicon.svg" type="image/svg+xml">',
				'<link rel="icon" href="/icons/favicon-32x32.png" type="image/png" sizes="32x32">',
				'<link rel="icon" href="/icons/favicon-16x16.png" type="image/png" sizes="16x16">',
				'<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" sizes="180x180">',
				'<link rel="manifest" href="/icons/site.webmanifest">',
				'<meta name="theme-color" content="#5b5bd6">',
			].join('\n'),
		);
		expect(htmlSnippet({ ...site, path: '/' }, false)).not.toContain('favicon.svg');
		expect(htmlSnippet({ ...site, path: '/' }, false)).toContain('href="/favicon.ico"');
	});
});
