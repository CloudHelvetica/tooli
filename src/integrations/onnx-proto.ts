/**
 * Just enough protobuf to write ONNX models (the Image Upscaler builds its own, see esrgan.ts) and
 * to shrink one: `quantizeWeights` stores a model's large float weights as 8-bit integers.
 */

export class Proto {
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
	/** Already-encoded fields (tag included), copied as they are. */
	raw(data: Uint8Array) {
		this.flush();
		this.chunks.push(data);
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

export interface Field {
	field: number;
	wire: number;
	/** The whole field, tag included, to copy it unchanged. */
	encoded: Uint8Array;
	/** Varint fields: the value. */
	value?: bigint;
	/** Length-delimited fields: the payload. */
	data?: Uint8Array;
}

/** The top-level fields of a protobuf message, in order. */
export function readFields(bytes: Uint8Array): Field[] {
	const out: Field[] = [];
	let i = 0;
	const varint = () => {
		let v = 0n;
		let shift = 0n;
		for (;;) {
			if (i >= bytes.length) throw new Error('Truncated protobuf');
			const b = bytes[i++]!;
			v |= BigInt(b & 127) << shift;
			if (b < 128) return v;
			shift += 7n;
		}
	};
	while (i < bytes.length) {
		const start = i;
		const tag = Number(varint());
		const field = tag >>> 3;
		const wire = tag & 7;
		const f: Partial<Field> = { field, wire };
		if (wire === 0) f.value = varint();
		else if (wire === 1) i += 8;
		else if (wire === 5) i += 4;
		else if (wire === 2) {
			const length = Number(varint());
			f.data = bytes.subarray(i, i + length);
			i += length;
		} else throw new Error(`Unsupported protobuf wire type ${wire}`);
		if (i > bytes.length) throw new Error('Truncated protobuf');
		f.encoded = bytes.subarray(start, i);
		out.push(f as Field);
	}
	return out;
}

/** Packed or unpacked repeated varints (e.g. a tensor's dims). */
function readInts(fields: Field[], field: number): number[] {
	const out: number[] = [];
	for (const f of fields) {
		if (f.field !== field) continue;
		if (f.wire === 0) out.push(Number(BigInt.asIntN(64, f.value!)));
		else if (f.data) for (const p of readFields(packedAsFields(f.data))) out.push(Number(p.value));
	}
	return out;
}

/** Packed varints, re-tagged as field 1 so readFields can split them. */
function packedAsFields(data: Uint8Array): Uint8Array {
	const out: number[] = [];
	let i = 0;
	while (i < data.length) {
		out.push(0x08);
		do out.push(data[i]!);
		while (data[i++]! >= 128);
	}
	return Uint8Array.from(out);
}

// ONNX field numbers and enums used below.
const MODEL_GRAPH = 7;
const GRAPH_NODE = 1;
const GRAPH_INITIALIZER = 5;
const TENSOR_DIMS = 1;
const TENSOR_TYPE = 2;
const TENSOR_FLOAT_DATA = 4;
const TENSOR_NAME = 8;
const TENSOR_RAW = 9;
const TENSOR_LOCATION = 14;
const FLOAT = 1;
const INT8 = 3;
const ATTR_INT = 2;

function tensor(name: string, dims: number[], type: number, raw: Uint8Array) {
	const p = new Proto();
	for (const d of dims) p.int(TENSOR_DIMS, d);
	return p.int(TENSOR_TYPE, type).string(TENSOR_NAME, name).bytes(TENSOR_RAW, raw);
}

function node(op: string, inputs: string[], outputs: string[], attrs: Proto[] = []) {
	const n = new Proto();
	for (const i of inputs) n.string(1, i);
	for (const o of outputs) n.string(2, o);
	n.string(3, outputs[0]!).string(4, op);
	for (const a of attrs) n.message(5, a);
	return n;
}

/**
 * Store every float weight with at least `minSize` values and two or more dimensions (convolution
 * kernels, matrices) as int8, one scale per output channel (the first dimension), and add a
 * Cast and Mul that turn it back into the original name. ONNX Runtime folds those when it loads
 * the model, so it runs in float32 as before, from a file a quarter of the size.
 */
export function quantizeWeights(model: Uint8Array, minSize = 1024): Uint8Array {
	const modelFields = readFields(model);
	const graphField = modelFields.find((f) => f.field === MODEL_GRAPH);
	if (!graphField?.data) throw new Error('Not an ONNX model: no graph');
	const newNodes: Proto[] = [];
	const rest = new Proto();
	for (const f of readFields(graphField.data)) {
		if (f.field !== GRAPH_INITIALIZER || !f.data) {
			rest.raw(f.encoded);
			continue;
		}
		const t = readFields(f.data);
		const dims = readInts(t, TENSOR_DIMS);
		const type = Number(t.find((x) => x.field === TENSOR_TYPE)?.value ?? 0);
		const name = new TextDecoder().decode(t.find((x) => x.field === TENSOR_NAME)?.data);
		if (t.some((x) => x.field === TENSOR_LOCATION && x.value === 1n))
			throw new Error(`${name}: external tensor data isn't supported`);
		const count = dims.reduce((a, b) => a * b, 1);
		if (type !== FLOAT || dims.length < 2 || count < minSize) {
			rest.raw(f.encoded);
			continue;
		}
		const values = floatData(t, count, name);
		const channels = dims[0]!;
		const per = count / channels;
		const q = new Int8Array(count);
		const scales = new Float32Array(channels);
		for (let c = 0; c < channels; c++) {
			let max = 0;
			for (let k = c * per; k < (c + 1) * per; k++) max = Math.max(max, Math.abs(values[k]!));
			const scale = max / 127 || 1;
			scales[c] = scale;
			for (let k = c * per; k < (c + 1) * per; k++) q[k] = Math.round(values[k]! / scale);
		}
		const scaleDims = [channels, ...dims.slice(1).map(() => 1)];
		rest.message(GRAPH_INITIALIZER, tensor(`${name}__q`, dims, INT8, new Uint8Array(q.buffer)));
		rest.message(
			GRAPH_INITIALIZER,
			tensor(`${name}__scale`, scaleDims, FLOAT, new Uint8Array(scales.buffer)),
		);
		const to = new Proto().string(1, 'to').int(20, ATTR_INT).int(3, FLOAT);
		newNodes.push(node('Cast', [`${name}__q`], [`${name}__f`], [to]));
		newNodes.push(node('Mul', [`${name}__f`, `${name}__scale`], [name]));
	}
	// Nodes must be in order of use, so the new ones go first.
	const graph = new Proto();
	for (const n of newNodes) graph.message(GRAPH_NODE, n);
	graph.raw(rest.finish());
	const out = new Proto();
	for (const f of modelFields) {
		if (f === graphField) out.bytes(MODEL_GRAPH, graph.finish());
		else out.raw(f.encoded);
	}
	return out.finish();
}

function floatData(t: Field[], count: number, name: string): Float32Array {
	const raw = t.find((x) => x.field === TENSOR_RAW)?.data;
	const packed = t.find((x) => x.field === TENSOR_FLOAT_DATA)?.data;
	const bytes = raw ?? packed;
	if (!bytes || bytes.length !== count * 4) throw new Error(`${name}: unexpected tensor data`);
	return new Float32Array(bytes.slice().buffer);
}
