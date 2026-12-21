/**
 * The speed test itself (browser only): pings and floods of test data over a WebRTC data channel
 * that both devices open on the connection they already share. Either side can start a run; the
 * other answers, and both end up with the same numbers.
 */
import { pingStats, steadySpeed, type PingStats } from './logic';

export interface SpeedResult {
	ping: PingStats;
	/** Megabits per second from this device to the other, and back. */
	up: number;
	down: number;
}

export type Phase = 'ping' | 'down' | 'up';

type Message =
	| { t: 'ping' | 'pong'; n: number }
	| { t: 'send'; ms: number }
	| { t: 'recv' }
	| { t: 'done' }
	| { t: 'report'; samples: { bytes: number; ms: number }[] }
	| { t: 'busy' }
	| { t: 'summary'; result: SpeedResult };

const PINGS = 15;
const FLOOD_MS = 5000;
const SAMPLE_MS = 250;
const HIGH_WATER = 8 * 1024 * 1024;
const LOW_WATER = 1024 * 1024;
/** Fixed on both sides, so neither has to announce it. Below 256 for browsers with few streams. */
const CHANNEL_ID = 200;

export class SpeedSession {
	/** Called when the other device ran a test: the result, seen from this device. */
	onRemoteResult: (result: SpeedResult) => void = () => {};
	onRemoteStart: () => void = () => {};
	onClose: () => void = () => {};
	readonly ready: Promise<void>;

	private readonly channel: RTCDataChannel;
	private readonly chunk: Uint8Array<ArrayBuffer>;
	private busy = false;
	private pongs = new Map<number, (at: number) => void>();
	/** Counting incoming test data: set while a flood is expected. */
	private counter?: {
		samples: { bytes: number; ms: number }[];
		bytes: number;
		since: number;
		onSample?: (mbps: number) => void;
	};
	private waiting?: { type: Message['t']; resolve: (message: Message) => void; reject: (err: Error) => void };

	constructor(pc: RTCPeerConnection) {
		this.channel = pc.createDataChannel('tooli-speed', { negotiated: true, id: CHANNEL_ID, ordered: true });
		this.channel.binaryType = 'arraybuffer';
		this.channel.bufferedAmountLowThreshold = LOW_WATER;
		const max = pc.sctp?.maxMessageSize ?? 16 * 1024;
		this.chunk = new Uint8Array(max >= 64 * 1024 ? 64 * 1024 : 16 * 1024);
		crypto.getRandomValues(this.chunk.subarray(0, 4096));
		this.ready = new Promise((resolve, reject) => {
			if (this.channel.readyState === 'open') return resolve();
			this.channel.addEventListener('open', () => resolve(), { once: true });
			this.channel.addEventListener('error', () => reject(new Error('The test channel couldn’t open.')), {
				once: true,
			});
		});
		this.channel.addEventListener('message', (event) => this.receive(event.data as string | ArrayBuffer));
		this.channel.addEventListener('close', () => {
			this.waiting?.reject(new Error('The other device disconnected.'));
			this.onClose();
		});
	}

	close(): void {
		this.channel.close();
	}

	private send(message: Message): void {
		this.channel.send(JSON.stringify(message));
	}

	private expect<T extends Message['t']>(type: T, timeout: number): Promise<Extract<Message, { t: T }>> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.waiting = undefined;
				reject(new Error('The other device stopped answering.'));
			}, timeout);
			this.waiting = {
				type,
				resolve: (message) => {
					clearTimeout(timer);
					resolve(message as Extract<Message, { t: T }>);
				},
				reject: (err) => {
					clearTimeout(timer);
					reject(err);
				},
			};
		});
	}

	private receive(data: string | ArrayBuffer): void {
		if (typeof data !== 'string') {
			const counter = this.counter;
			if (!counter) return;
			const now = performance.now();
			if (!counter.since) counter.since = now;
			counter.bytes += data.byteLength;
			if (now - counter.since >= SAMPLE_MS) {
				const sample = { bytes: counter.bytes, ms: now - counter.since };
				counter.samples.push(sample);
				counter.onSample?.((sample.bytes * 8) / 1_000_000 / (sample.ms / 1000));
				counter.bytes = 0;
				counter.since = now;
			}
			return;
		}
		let message: Message;
		try {
			message = JSON.parse(data) as Message;
		} catch {
			return;
		}
		if (this.waiting && (message.t === this.waiting.type || message.t === 'busy')) {
			const { resolve, reject } = this.waiting;
			this.waiting = undefined;
			if (message.t === 'busy') reject(new Error('The other device is already running a test.'));
			else resolve(message);
			return;
		}
		switch (message.t) {
			case 'ping':
				this.send({ t: 'pong', n: message.n });
				break;
			case 'pong':
				this.pongs.get(message.n)?.(performance.now());
				break;
			case 'send':
				// The other device wants data from us.
				if (this.busy && !this.counter) return this.send({ t: 'busy' });
				this.onRemoteStart();
				void this.flood(Math.min(message.ms, 15000)).then(() => this.send({ t: 'done' }));
				break;
			case 'recv':
				this.counter = { samples: [], bytes: 0, since: 0 };
				break;
			case 'done':
				if (this.counter) {
					const { samples } = this.counter;
					this.counter = undefined;
					this.send({ t: 'report', samples });
				}
				break;
			case 'summary':
				this.onRemoteResult({ ping: message.result.ping, up: message.result.down, down: message.result.up });
				break;
			default:
				break;
		}
	}

	/** Send test data as fast as the channel takes it, for `ms` milliseconds. */
	private async flood(ms: number, onSent?: (bytes: number) => void): Promise<void> {
		const end = performance.now() + ms;
		const channel = this.channel;
		while (performance.now() < end && channel.readyState === 'open') {
			if (channel.bufferedAmount > HIGH_WATER) {
				await new Promise<void>((resolve) => {
					const done = () => {
						channel.removeEventListener('bufferedamountlow', done);
						channel.removeEventListener('close', done);
						resolve();
					};
					channel.addEventListener('bufferedamountlow', done);
					channel.addEventListener('close', done);
				});
				continue;
			}
			// A burst per turn of the event loop: enough to keep the buffer fed, not enough to freeze the page.
			for (let i = 0; i < 16 && channel.bufferedAmount <= HIGH_WATER; i++) {
				channel.send(this.chunk);
				onSent?.(this.chunk.byteLength);
			}
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	}

	private async pingOnce(n: number): Promise<number | undefined> {
		const start = performance.now();
		const reply = new Promise<number | undefined>((resolve) => {
			const timer = setTimeout(() => {
				this.pongs.delete(n);
				resolve(undefined);
			}, 2000);
			this.pongs.set(n, (at) => {
				clearTimeout(timer);
				this.pongs.delete(n);
				resolve(at - start);
			});
		});
		this.send({ t: 'ping', n });
		return reply;
	}

	/** Run a full test from this device. `progress` gets the phase and, while flooding, the live speed. */
	async run(progress: (phase: Phase, mbps?: number) => void): Promise<SpeedResult> {
		if (this.busy) throw new Error('A test is already running.');
		this.busy = true;
		try {
			await this.ready;
			progress('ping');
			const times: (number | undefined)[] = [];
			for (let n = 0; n < PINGS; n++) {
				times.push(await this.pingOnce(n));
				await new Promise((resolve) => setTimeout(resolve, 60));
			}
			const ping = pingStats(times);
			if (!ping.received) throw new Error('The other device isn’t answering.');

			progress('down');
			this.counter = { samples: [], bytes: 0, since: 0, onSample: (speed) => progress('down', speed) };
			this.send({ t: 'send', ms: FLOOD_MS });
			await this.expect('done', FLOOD_MS + 20000);
			const down = steadySpeed(this.counter.samples);
			this.counter = undefined;

			progress('up');
			this.send({ t: 'recv' });
			const started = performance.now();
			const sent = { bytes: 0 };
			const ticker = setInterval(() => {
				// Live figure while sending: what has been handed to the channel, less what still waits in its buffer.
				const elapsed = performance.now() - started;
				const left = Math.max(0, sent.bytes - this.channel.bufferedAmount);
				progress('up', (left * 8) / 1_000_000 / (elapsed / 1000));
			}, SAMPLE_MS);
			try {
				await this.flood(FLOOD_MS, (bytes) => (sent.bytes += bytes));
			} finally {
				clearInterval(ticker);
			}
			this.send({ t: 'done' });
			const report = await this.expect('report', 30000);
			const up = steadySpeed(report.samples);

			const result: SpeedResult = { ping, up, down };
			this.send({ t: 'summary', result });
			return result;
		} finally {
			this.busy = false;
			this.counter = undefined;
		}
	}
}
