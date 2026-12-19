/**
 * Build the Image Upscaler's ONNX model from Real-ESRGAN's official weights.
 *
 * Real-ESRGAN publishes "realesr-general-x4v3" (BSD-3-Clause) only as a PyTorch checkpoint. Its
 * network, SRVGGNetCompact, is a plain stack: a 3×3 convolution, then 32 × (PReLU, 3×3
 * convolution), a last PReLU and convolution to 48 channels, and a 4× pixel shuffle. So rather
 * than depend on a third-party conversion, the build reads the checkpoint (a ZIP holding a
 * pickle and raw tensors) and writes that graph as ONNX itself. The page adds the network's
 * skip connection (the input, enlarged 4× by nearest neighbour) after running it.
 */
import { extract, readZip, bytesSource } from '../lib/unzip';

export interface Tensor {
	shape: number[];
	data: Float32Array;
}

// ---------------------------------------------------------------------------------------------
// The checkpoint: a minimal unpickler for PyTorch state dicts

type Value = unknown;
interface Global {
	global: string;
}
interface Rebuilt {
	tensor: { storage: string; offset: number; shape: number[] };
}

/** Run the pickle in `data.pkl`, returning each tensor's storage key, offset and shape by name. */
export function unpickleStateDict(pkl: Uint8Array): Map<string, Rebuilt['tensor']> {
	const view = new DataView(pkl.buffer, pkl.byteOffset, pkl.byteLength);
	const stack: Value[] = [];
	const marks: number[] = [];
	const memo = new Map<number, Value>();
	const MARK = Symbol('mark');
	let i = 0;
	const text = (n: number) => new TextDecoder().decode(pkl.subarray(i, (i += n)));
	const popMark = () => {
		const at = marks.pop()!;
		return stack.splice(at);
	};
	for (;;) {
		const op = pkl[i++];
		switch (op) {
			case 0x80: // PROTO
				i++;
				break;
			case 0x7d: // EMPTY_DICT
				stack.push(new Map());
				break;
			case 0x29: // EMPTY_TUPLE
				stack.push([]);
				break;
			case 0x28: // MARK
				marks.push(stack.length);
				break;
			case 0x71: // BINPUT
				memo.set(pkl[i++]!, stack.at(-1));
				break;
			case 0x72: // LONG_BINPUT
				memo.set(view.getUint32(i, true), stack.at(-1));
				i += 4;
				break;
			case 0x68: // BINGET
				stack.push(memo.get(pkl[i++]!));
				break;
			case 0x6a: // LONG_BINGET
				stack.push(memo.get(view.getUint32(i, true)));
				i += 4;
				break;
			case 0x58: {
				// BINUNICODE
				const n = view.getUint32(i, true);
				i += 4;
				stack.push(text(n));
				break;
			}
			case 0x63: {
				// GLOBAL "module\nname\n"
				const end1 = pkl.indexOf(10, i);
				const module = text(end1 - i);
				i++;
				const end2 = pkl.indexOf(10, i);
				const name = text(end2 - i);
				i++;
				stack.push({ global: `${module}.${name}` } satisfies Global);
				break;
			}
			case 0x4b: // BININT1
				stack.push(pkl[i++]);
				break;
			case 0x4d: // BININT2
				stack.push(view.getUint16(i, true));
				i += 2;
				break;
			case 0x4a: // BININT
				stack.push(view.getInt32(i, true));
				i += 4;
				break;
			case 0x88: // NEWTRUE
				stack.push(true);
				break;
			case 0x89: // NEWFALSE
				stack.push(false);
				break;
			case 0x4e: // NONE
				stack.push(null);
				break;
			case 0x74: // TUPLE
				stack.push(popMark());
				break;
			case 0x85: // TUPLE1
				stack.push([stack.pop()]);
				break;
			case 0x86: // TUPLE2
				stack.push(stack.splice(-2));
				break;
			case 0x87: // TUPLE3
				stack.push(stack.splice(-3));
				break;
			case 0x51: {
				// BINPERSID: ('storage', type, key, location, size)
				const pid = stack.pop() as Value[];
				stack.push({ storage: String(pid[2]) });
				break;
			}
			case 0x52: {
				// REDUCE
				const args = stack.pop() as Value[];
				const fn = stack.pop() as Global;
				if (fn.global === 'torch._utils._rebuild_tensor_v2') {
					const [storage, offset, shape] = args as [{ storage: string }, number, number[]];
					stack.push({ tensor: { storage: storage.storage, offset, shape: [...shape] } } satisfies Rebuilt);
				} else if (fn.global === 'collections.OrderedDict') stack.push(new Map());
				else stack.push({ global: fn.global, args });
				break;
			}
			case 0x73: {
				// SETITEM
				const value = stack.pop();
				const key = stack.pop();
				(stack.at(-1) as Map<Value, Value>).set(key, value);
				break;
			}
			case 0x75: {
				// SETITEMS
				const items = popMark();
				const dict = stack.at(-1) as Map<Value, Value>;
				for (let k = 0; k < items.length; k += 2) dict.set(items[k], items[k + 1]);
				break;
			}
			case 0x62: // BUILD: state for an object; tensors' and dicts' extra state is not needed.
				stack.pop();
				break;
			case 0x2e: {
				// STOP
				const root = stack.pop() as Map<string, Value>;
				// Real-ESRGAN wraps the weights as {"params": …} (or "params_ema").
				const dict = (root.get('params_ema') ?? root.get('params') ?? root) as Map<string, Value>;
				const out = new Map<string, Rebuilt['tensor']>();
				for (const [k, v] of dict)
					if (v && typeof v === 'object' && 'tensor' in v) out.set(k, (v as Rebuilt).tensor);
				return out;
			}
			default:
				throw new Error(`Unsupported pickle opcode 0x${op?.toString(16)} at ${i - 1}`);
		}
		void MARK;
	}
}

/** Read every float32 tensor of a PyTorch checkpoint. */
export async function readCheckpoint(bytes: Uint8Array): Promise<Map<string, Tensor>> {
	const source = bytesSource(bytes);
	const { items } = await readZip(source);
	const pklItem = items.find((it) => it.name.endsWith('/data.pkl'));
	if (!pklItem) throw new Error('Not a PyTorch checkpoint: no data.pkl');
	const prefix = pklItem.name.slice(0, -'data.pkl'.length);
	const layout = unpickleStateDict(await extract(source, pklItem));
	const out = new Map<string, Tensor>();
	for (const [name, t] of layout) {
		const item = items.find((it) => it.name === `${prefix}data/${t.storage}`);
		if (!item) throw new Error(`Checkpoint is missing storage ${t.storage}`);
		const raw = await extract(source, item);
		const all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
		const count = t.shape.reduce((a, b) => a * b, 1);
		out.set(name, { shape: t.shape, data: all.slice(t.offset, t.offset + count) });
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// ONNX: a small protobuf writer for the messages this graph needs

class Proto {
	private parts: number[] = [];
	private chunks: Uint8Array[] = [];
	private flush() {
		if (this.parts.length) this.chunks.push(Uint8Array.from(this.parts));
		this.parts = [];
	}
	private varint(n: number | bigint) {
		let v = BigInt(n);
		if (v < 0n) v += 1n << 64n;
		while (v > 127n) {
			this.parts.push(Number((v & 127n) | 128n));
			v >>= 7n;
		}
		this.parts.push(Number(v));
	}
	int(field: number, n: number) {
		this.varint((field << 3) | 0);
		this.varint(n);
		return this;
	}
	bytes(field: number, data: Uint8Array) {
		this.varint((field << 3) | 2);
		this.varint(data.length);
		this.flush();
		this.chunks.push(data);
		return this;
	}
	string(field: number, s: string) {
		return this.bytes(field, new TextEncoder().encode(s));
	}
	message(field: number, m: Proto) {
		return this.bytes(field, m.finish());
	}
	float(field: number, f: number) {
		this.varint((field << 3) | 5);
		const b = new Uint8Array(4);
		new DataView(b.buffer).setFloat32(0, f, true);
		this.parts.push(...b);
		return this;
	}
	finish(): Uint8Array {
		this.flush();
		const total = this.chunks.reduce((s, c) => s + c.length, 0);
		const out = new Uint8Array(total);
		let o = 0;
		for (const c of this.chunks) {
			out.set(c, o);
			o += c.length;
		}
		return out;
	}
}

const FLOAT = 1;
const ATTR_INT = 2;
const ATTR_STRING = 3;
const ATTR_INTS = 7;

function attrInts(name: string, values: number[]) {
	const a = new Proto().string(1, name).int(20, ATTR_INTS);
	for (const v of values) a.int(8, v);
	return a;
}

function node(op: string, inputs: string[], outputs: string[], name: string, attrs: Proto[] = []) {
	const n = new Proto();
	for (const i of inputs) n.string(1, i);
	for (const o of outputs) n.string(2, o);
	n.string(3, name).string(4, op);
	for (const a of attrs) n.message(5, a);
	return n;
}

function initializer(name: string, t: Tensor) {
	const p = new Proto();
	for (const d of t.shape) p.int(1, d);
	p.int(2, FLOAT).string(8, name);
	return p.bytes(9, new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength));
}

function valueInfo(name: string, dims: (number | string)[]) {
	const shape = new Proto();
	for (const d of dims)
		shape.message(1, typeof d === 'number' ? new Proto().int(1, d) : new Proto().string(2, d));
	const tensorType = new Proto().int(1, FLOAT).message(2, shape);
	return new Proto().string(1, name).message(2, new Proto().message(1, tensorType));
}

/**
 * The SRVGGNetCompact body as ONNX: input "image" (1×3×H×W, RGB 0–1), output "residual"
 * (1×3×4H×4W), to which the caller adds the input enlarged 4× by nearest neighbour.
 */
export function buildOnnx(weights: Map<string, Tensor>): Uint8Array {
	const graph = new Proto();
	const convs = [...weights.keys()]
		.map((k) => /^body\.(\d+)\.weight$/.exec(k))
		.filter((m): m is RegExpExecArray => !!m)
		.map((m) => Number(m[1]))
		.sort((a, b) => a - b);
	let current = 'image';
	let lastChannels = 0;
	for (const index of convs) {
		const w = weights.get(`body.${index}.weight`)!;
		const out = `x${index}`;
		if (w.shape.length === 4) {
			const b = weights.get(`body.${index}.bias`);
			graph.message(
				1,
				node(
					'Conv',
					[current, `body.${index}.weight`, ...(b ? [`body.${index}.bias`] : [])],
					[out],
					`conv${index}`,
					[attrInts('kernel_shape', w.shape.slice(2)), attrInts('pads', [1, 1, 1, 1])],
				),
			);
			graph.message(5, initializer(`body.${index}.weight`, w));
			if (b) graph.message(5, initializer(`body.${index}.bias`, b));
			lastChannels = w.shape[0]!;
		} else {
			// PReLU: one slope per channel, shaped to broadcast over H and W.
			graph.message(1, node('PRelu', [current, `body.${index}.weight`], [out], `prelu${index}`));
			graph.message(5, initializer(`body.${index}.weight`, { shape: [w.shape[0]!, 1, 1], data: w.data }));
		}
		current = out;
	}
	const scale = Math.round(Math.sqrt(lastChannels / 3));
	graph.message(
		1,
		node('DepthToSpace', [current], ['residual'], 'upsampler', [
			new Proto().string(1, 'blocksize').int(20, ATTR_INT).int(3, scale),
			new Proto().string(1, 'mode').int(20, ATTR_STRING).string(4, 'CRD'),
		]),
	);
	graph.string(2, 'realesr-general-x4v3');
	graph.message(11, valueInfo('image', [1, 3, 'height', 'width']));
	graph.message(12, valueInfo('residual', [1, 3, 'out_height', 'out_width']));
	const model = new Proto()
		.int(1, 8) // ir_version
		.string(2, 'tooli')
		.message(7, graph)
		.message(8, new Proto().string(1, '').int(2, 17)); // opset 17
	return model.finish();
}
