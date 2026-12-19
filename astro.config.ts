import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { LINUX_IMAGE_DIR, linuxImage } from './src/integrations/linux-image';
import { serviceWorker } from './src/integrations/service-worker';
import { models, MODELS_DIR } from './src/integrations/models';
import { PRECOMPRESSED_DIR, precompress } from './src/integrations/precompress';
import { PYODIDE_DIR, pyodidePackages } from './src/integrations/pyodide';
import { vendorAssets } from './src/integrations/vendor-assets';

// `SITE_URL` / `BASE_PATH` let any host (GitHub Pages, Netlify, a subfolder…)
// build the site without touching code.
const base = process.env.BASE_PATH || '/';
const withBase = (path: string) => `${base.replace(/\/$/, '')}${path}`;
const TESSERACT_CORE = 'node_modules/tesseract.js-core';

export default defineConfig({
	site: process.env.SITE_URL || 'https://tooli.tools',
	base,
	trailingSlash: 'ignore',
	output: 'static',
	integrations: [
		sitemap(),
		// The Linux sandbox's kernel and RAM disk, built from Alpine Linux; see the integration.
		linuxImage(),
		// Models for tools that use machine learning, downloaded at build time; see the integration.
		models(),
		// Python packages (numpy, pandas, matplotlib…) for the Python notebook; see the integration.
		pyodidePackages(),
		// Large WebAssembly files, gzipped ahead of time and inflated in the browser; see the integration.
		precompress({
			'pandoc.wasm.gz': 'node_modules/pandoc-wasm/src/pandoc.wasm',
			'typst_ts_web_compiler_bg.wasm.gz':
				'node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm',
		}),
		// Files libraries fetch at run time, served from our own origin so they work offline.
		vendorAssets({
			// pdf.js's data, so PDFs render offline.
			'vendor/pdfjs/cmaps': 'node_modules/pdfjs-dist/cmaps',
			'vendor/pdfjs/standard_fonts': 'node_modules/pdfjs-dist/standard_fonts',
			'vendor/pdfjs/wasm': 'node_modules/pdfjs-dist/wasm',
			'vendor/pdfjs/iccs': 'node_modules/pdfjs-dist/iccs',
			'vendor/linux': LINUX_IMAGE_DIR,
			// The OCR engine (see src/tools/ocr/engine.ts): tesseract.js's worker, Tesseract in
			// WebAssembly with SIMD plus a build for browsers without it (the worker loads the
			// .wasm from its own folder), and the English model (LSTM only, ~3 MB compressed).
			'vendor/tesseract/worker.min.js': 'node_modules/tesseract.js/dist/worker.min.js',
			'vendor/tesseract/tesseract-core-simd-lstm.js': `${TESSERACT_CORE}/tesseract-core-simd-lstm.js`,
			'vendor/tesseract/tesseract-core-simd-lstm.wasm': `${TESSERACT_CORE}/tesseract-core-simd-lstm.wasm`,
			'vendor/tesseract/tesseract-core-lstm.js': `${TESSERACT_CORE}/tesseract-core-lstm.js`,
			'vendor/tesseract/tesseract-core-lstm.wasm': `${TESSERACT_CORE}/tesseract-core-lstm.wasm`,
			// Machine-learning models, such as the Background Remover's (see src/integrations/models.ts).
			'vendor/models': MODELS_DIR,
			'vendor/tesseract/eng.traineddata.gz':
				'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
			// 7-Zip in WebAssembly (LGPL with the unRAR restriction; see its License.txt), for the archive tools.
			'vendor/7zip/7zz.wasm': 'node_modules/7z-wasm/7zz.wasm',
			// ONNX Runtime for Transformers.js (AI PII Redactor, AI Chat): the version it bundles, not ours.
			// The asyncify build runs WebGPU; the plain build is for the CPU, because the asyncify one has
			// no CPU kernel for 4-bit embeddings (GatherBlockQuantized).
			'vendor/ort/ort-wasm-simd-threaded.mjs':
				'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs',
			'vendor/ort/ort-wasm-simd-threaded.wasm':
				'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
			'vendor/ort/ort-wasm-simd-threaded.asyncify.mjs':
				'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs',
			'vendor/ort/ort-wasm-simd-threaded.asyncify.wasm':
				'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm',
			// The plain build for the CPU: the WebGPU one above has no CPU kernel for the model's
			// quantized embeddings (GatherBlockQuantized).
			'vendor/ort/ort-wasm-simd-threaded.mjs':
				'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs',
			'vendor/ort/ort-wasm-simd-threaded.wasm':
				'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
			// SQL Studio's database engine: DuckDB's worker and WebAssembly (the build with native exceptions).
			'vendor/duckdb/duckdb-browser-eh.worker.js':
				'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js',
			'vendor/duckdb/duckdb-eh.wasm': 'node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm',
			// The packet viewer's Wireshark dissectors: wiregasm (GPL-2.0-or-later), served unmodified and
			// loaded at run time rather than bundled. Only the gzipped WebAssembly and data are shipped.
			'vendor/wiregasm/module.js': 'node_modules/@goodtools/wiregasm/dist/module.js',
			'vendor/wiregasm/wiregasm.js': 'node_modules/@goodtools/wiregasm/dist/wiregasm.js',
			'vendor/wiregasm/wiregasm.wasm.gz': 'node_modules/@goodtools/wiregasm/dist/wiregasm.wasm.gz',
			'vendor/wiregasm/wiregasm.data.gz': 'node_modules/@goodtools/wiregasm/dist/wiregasm.data.gz',
			// The document converter: pandoc (GPL-2.0-or-later, the official build, unmodified) and the
			// Typst compiler with its fonts (Libertinus Serif and New Computer Modern: OFL; DejaVu: free licence).
			// The Python notebook: Pyodide (MPL-2.0) served unmodified, plus the packages extracted by
			// src/integrations/pyodide.ts.
			...Object.fromEntries(
				['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'].map(
					(file) => [`vendor/pyodide/${file}`, `node_modules/pyodide/${file}`],
				),
			),
			'vendor/pyodide': PYODIDE_DIR,
			'vendor/pandoc/pandoc.wasm.gz': `${PRECOMPRESSED_DIR}/pandoc.wasm.gz`,
			'vendor/typst/typst_ts_web_compiler_bg.wasm.gz': `${PRECOMPRESSED_DIR}/typst_ts_web_compiler_bg.wasm.gz`,
			...Object.fromEntries(
				[
					'LibertinusSerif-Regular.otf',
					'LibertinusSerif-Bold.otf',
					'LibertinusSerif-Italic.otf',
					'LibertinusSerif-BoldItalic.otf',
					'DejaVuSansMono.ttf',
					'DejaVuSansMono-Bold.ttf',
					'NewCMMath-Regular.otf',
				].map((font) => [`vendor/typst/fonts/${font}`, `node_modules/@typst-wasm/fonts/dist/files/${font}`]),
			),
		}),
		// Offline support and the installed app's file and share handling; see src/integrations/sw-template.js.
		serviceWorker(),
	],
	// Old URLs from v1 keep working. Destinations are not base-prefixed by Astro.
	redirects: {
		'/character_counter': withBase('/text-stats'),
		'/url-percent-encoding': withBase('/url-encode'),
		'/json-xml-converter': withBase('/json-xml'),
	},
	vite: {
		plugins: [tailwindcss()],
		// The HEIC decoder (libheif in WebAssembly, ~3.2 MB) is one lazily loaded chunk by design.
		build: { chunkSizeWarningLimit: 3500 },
	},
});
