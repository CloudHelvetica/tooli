import { describe, expect, it } from 'vitest';
import { buildOnnx, readCheckpoint, type Tensor } from './esrgan';
import { quantizeWeights } from './onnx-proto';

// A tiny SRVGGNetCompact-shaped checkpoint (conv 3→2, PReLU, conv 2→48) written by Python's pickle
// the way torch.save writes one: a stored ZIP holding data.pkl and one file per storage.
const TINY =
	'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';
const bytes = () => Uint8Array.from(atob(TINY), (c) => c.charCodeAt(0));

/** The network computed directly: convolutions, PReLU and a CRD pixel shuffle. */
function reference(w: Map<string, Tensor>, input: Float32Array, H: number, W: number): Float32Array {
	let x = { c: 3, data: input };
	const keys = [...w.keys()]
		.filter((k) => k.endsWith('.weight'))
		.sort((a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]));
	for (const key of keys) {
		const wt = w.get(key)!;
		if (wt.shape.length === 4) {
			const b = w.get(key.replace('weight', 'bias'))!;
			const [O, I] = wt.shape as [number, number];
			const o = new Float32Array(O * H * W);
			for (let oc = 0; oc < O; oc++)
				for (let y = 0; y < H; y++)
					for (let xx = 0; xx < W; xx++) {
						let s = b.data[oc]!;
						for (let ic = 0; ic < I; ic++)
							for (let ky = 0; ky < 3; ky++)
								for (let kx = 0; kx < 3; kx++) {
									const yy = y + ky - 1;
									const xc = xx + kx - 1;
									if (yy < 0 || yy >= H || xc < 0 || xc >= W) continue;
									s += wt.data[((oc * I + ic) * 3 + ky) * 3 + kx]! * x.data[(ic * H + yy) * W + xc]!;
								}
						o[(oc * H + y) * W + xx] = s;
					}
			x = { c: O, data: o };
		} else {
			for (let c = 0; c < x.c; c++)
				for (let p = 0; p < H * W; p++) {
					const v = x.data[c * H * W + p]!;
					if (v < 0) x.data[c * H * W + p] = v * wt.data[c]!;
				}
		}
	}
	const r = 4;
	const out = new Float32Array(3 * H * r * W * r);
	for (let c = 0; c < 3; c++)
		for (let y = 0; y < H * r; y++)
			for (let xx = 0; xx < W * r; xx++)
				out[(c * H * r + y) * W * r + xx] =
					x.data[((c * r * r + (y % r) * r + (xx % r)) * H + Math.floor(y / r)) * W + Math.floor(xx / r)]!;
	return out;
}

describe('Real-ESRGAN conversion', () => {
	it('reads the checkpoint', async () => {
		const w = await readCheckpoint(bytes());
		expect([...w.keys()]).toEqual([
			'body.0.weight',
			'body.0.bias',
			'body.1.weight',
			'body.2.weight',
			'body.2.bias',
		]);
		expect(w.get('body.2.weight')!.shape).toEqual([48, 2, 3, 3]);
		expect(w.get('body.2.weight')!.data).toHaveLength(864);
	});
	it('writes an ONNX model that ONNX Runtime runs to the same result', async () => {
		const w = await readCheckpoint(bytes());
		const onnx = buildOnnx(w);
		const ort = await import('onnxruntime-web');
		const session = await ort.InferenceSession.create(onnx);
		const H = 5;
		const W = 4;
		const input = new Float32Array(3 * H * W).map((_, i) => ((i * 37) % 100) / 100);
		const result = await session.run({ image: new ort.Tensor('float32', input, [1, 3, H, W]) });
		expect(result.residual!.dims).toEqual([1, 3, H * 4, W * 4]);
		const got = result.residual!.data as Float32Array;
		const want = reference(w, input.slice(), H, W);
		let diff = 0;
		for (let i = 0; i < want.length; i++) diff = Math.max(diff, Math.abs(got[i]! - want[i]!));
		expect(diff).toBeLessThan(1e-4);
	});
	it('stores weights as int8 that run to nearly the same result', async () => {
		const w = await readCheckpoint(bytes());
		const onnx = buildOnnx(w);
		const small = quantizeWeights(onnx, 16);
		// Most of the model is the two convolutions' weights, now a byte each instead of four.
		expect(small.length).toBeLessThan(onnx.length * 0.6);
		const ort = await import('onnxruntime-web');
		const H = 5;
		const W = 4;
		const input = new Float32Array(3 * H * W).map((_, i) => ((i * 37) % 100) / 100);
		const run = async (model: Uint8Array) => {
			const session = await ort.InferenceSession.create(model);
			const result = await session.run({ image: new ort.Tensor('float32', input, [1, 3, H, W]) });
			return result.residual!.data as Float32Array;
		};
		const want = await run(onnx);
		const got = await run(small);
		let diff = 0;
		let scale = 0;
		for (let i = 0; i < want.length; i++) {
			diff = Math.max(diff, Math.abs(got[i]! - want[i]!));
			scale = Math.max(scale, Math.abs(want[i]!));
		}
		expect(diff).toBeGreaterThan(0);
		expect(diff / scale).toBeLessThan(0.03);
	});
});
