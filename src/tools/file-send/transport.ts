/**
 * The two ways File Send connects two browsers (browser only). Either way the result is a `Link`:
 * an encrypted WebRTC data channel straight between the devices, carrying framed messages.
 *
 * - `codeLink`: both sides enter the same code. Trystero finds the other device through public
 *   Nostr relays; the connection details it posts there are encrypted with the code.
 * - `inviteLink`: no relay at all. One side shows an invite (as a QR code, link or text), the
 *   other answers with a reply, and the two connect from those alone.
 */
import { safetyWords, sdpFingerprints } from './logic';

export const STUN = [
	{ urls: 'stun:stun.l.google.com:19302' },
	{ urls: 'stun:stun1.l.google.com:19302' },
	{ urls: 'stun:stun.cloudflare.com:3478' },
];

export interface Link {
	/** Largest frame to send at once. */
	readonly chunkSize: number;
	/** Send one frame; resolves once it is queued and the channel has room for more. */
	send(frame: Uint8Array): Promise<void>;
	onFrame: (frame: Uint8Array) => void;
	onClose: () => void;
	close(): void;
	/** The words both screens should show, and how the devices reach each other. */
	details(): Promise<{ words: string[]; local?: string; remote?: string }>;
	/** The WebRTC connection underneath, for tools that open their own channel on it. */
	connection(): RTCPeerConnection | undefined;
}

async function connectionDetails(pc: RTCPeerConnection | null | undefined) {
	if (!pc) return { words: [] };
	const words = safetyWords(
		sdpFingerprints(pc.localDescription?.sdp ?? ''),
		sdpFingerprints(pc.remoteDescription?.sdp ?? ''),
	);
	let local: string | undefined;
	let remote: string | undefined;
	try {
		const stats = await pc.getStats();
		stats.forEach((s) => {
			if (s.type === 'candidate-pair' && (s.nominated || s.selected) && s.state === 'succeeded') {
				local = stats.get(s.localCandidateId)?.candidateType;
				remote = stats.get(s.remoteCandidateId)?.candidateType;
			}
		});
	} catch {
		/* stats are only a nicety */
	}
	return { words, local, remote };
}

// ---- With a code, through Nostr relays -------------------------------------------------------

export interface CodeLinkOptions {
	code: string;
	/** Relay URLs to use instead of Trystero's public defaults. */
	relays?: string[];
	signal: AbortSignal;
	onStatus?: (text: string) => void;
	/** Keeps tools apart: devices only meet others using the same code in the same tool. */
	appId?: string;
}

/** Wait in the code's room until the other device joins, then return the link to it. */
export async function codeLink({ code, relays, signal, onStatus, appId }: CodeLinkOptions): Promise<Link> {
	const { joinRoom } = await import('trystero');
	signal.throwIfAborted();
	const room = joinRoom(
		{
			appId: appId ?? 'tooli.tools/file-send/v1',
			password: code,
			maxUsers: 2,
			maxReceiveBytes: 4 * 1024 * 1024,
			rtcConfig: { iceServers: STUN },
			...(relays?.length ? { relayConfig: { urls: relays, redundancy: Math.min(relays.length, 5) } } : {}),
		},
		code,
	);
	const action = room.makeAction<Uint8Array>('frame');
	let left = false;
	const leave = () => {
		if (left) return;
		left = true;
		void room.leave();
	};
	signal.addEventListener('abort', leave, { once: true });

	return new Promise<Link>((resolve, reject) => {
		let peerId: string | null = null;
		let lastError = '';
		room.onError((error) => {
			lastError = error.code;
			if (error.code === 'decrypt-failed') onStatus?.('Another device is using a different code…');
			if (error.code === 'peer-connect-failed') {
				onStatus?.('Found the other device, but your networks block a direct connection. Trying again…');
			}
			if (error.code === 'room-full') onStatus?.('Someone else is already connected with this code.');
		});
		signal.addEventListener(
			'abort',
			() => reject(signal.reason ?? new DOMException('Cancelled', 'AbortError')),
			{ once: true },
		);
		room.onPeerJoin(({ peerId: id }) => {
			if (peerId) return;
			peerId = id;
			const link: Link = {
				chunkSize: 192 * 1024,
				async send(frame) {
					await action.send(frame, { target: id });
				},
				onFrame: () => {},
				onClose: () => {},
				close: leave,
				details: () => connectionDetails(room.getPeers()[id]?.connection),
				connection: () => room.getPeers()[id]?.connection ?? undefined,
			};
			action.onMessage((data, { peerId: from }) => {
				if (from !== id) return;
				const raw = data as unknown as ArrayBuffer | ArrayBufferView;
				const bytes = ArrayBuffer.isView(raw)
					? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
					: new Uint8Array(raw);
				link.onFrame(bytes);
			});
			room.onPeerLeave(({ peerId: gone }) => {
				if (gone !== id) return;
				leave();
				link.onClose();
			});
			resolve(link);
		});
		void room.ready.catch((error: unknown) => {
			reject(new Error(lastError === 'relay-failed' ? 'Couldn’t reach any relay.' : String(error)));
		});
	});
}

// ---- With an invite, no relay ----------------------------------------------------------------

/** Gather ICE candidates for up to `ms`, so the description holds every route at once. */
function gathered(pc: RTCPeerConnection, ms = 4000): Promise<void> {
	if (pc.iceGatheringState === 'complete') return Promise.resolve();
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		pc.addEventListener('icegatheringstatechange', () => {
			if (pc.iceGatheringState === 'complete') {
				clearTimeout(timer);
				resolve();
			}
		});
	});
}

export interface InviteSide {
	/** The session description to hand to the other side. */
	description: RTCSessionDescriptionInit;
	/** For the side that made the invite: feed in the other side's reply. */
	accept(answer: RTCSessionDescriptionInit): Promise<void>;
	/** Resolves when the data channel opens. */
	link: Promise<Link>;
	close(): void;
}

function channelLink(pc: RTCPeerConnection): Promise<Link> {
	// Negotiated with a fixed id on both sides, so neither needs to wait for `ondatachannel`.
	const channel = pc.createDataChannel('tooli-file-send', { negotiated: true, id: 0, ordered: true });
	channel.binaryType = 'arraybuffer';
	const HIGH = 4 * 1024 * 1024;
	channel.bufferedAmountLowThreshold = 1024 * 1024;
	let closed = false;
	const link: Link = {
		chunkSize: 64 * 1024,
		async send(frame) {
			if (channel.readyState !== 'open') throw new Error('The other device disconnected.');
			channel.send(frame as Uint8Array<ArrayBuffer>);
			if (channel.bufferedAmount > HIGH) {
				await new Promise<void>((resolve) => {
					const done = () => {
						channel.removeEventListener('bufferedamountlow', done);
						channel.removeEventListener('close', done);
						resolve();
					};
					channel.addEventListener('bufferedamountlow', done);
					channel.addEventListener('close', done);
				});
			}
		},
		onFrame: () => {},
		onClose: () => {},
		close() {
			channel.close();
			pc.close();
		},
		details: () => connectionDetails(pc),
		connection: () => pc,
	};
	const ended = () => {
		if (closed) return;
		closed = true;
		pc.close();
		link.onClose();
	};
	channel.addEventListener('message', (e) => link.onFrame(new Uint8Array(e.data as ArrayBuffer)));
	channel.addEventListener('close', ended);
	return new Promise((resolve, reject) => {
		channel.addEventListener('open', () => resolve(link), { once: true });
		pc.addEventListener('connectionstatechange', () => {
			if (pc.connectionState === 'failed') {
				reject(
					new Error(
						'The devices couldn’t reach each other. Put them on the same Wi-Fi, or connect with a code instead.',
					),
				);
				ended();
			}
		});
	});
}

/** Start a connection: returns the invite to show the other device. */
export async function createInvite(): Promise<InviteSide> {
	const pc = new RTCPeerConnection({ iceServers: STUN });
	const link = channelLink(pc);
	await pc.setLocalDescription(await pc.createOffer());
	await gathered(pc);
	return {
		description: pc.localDescription!.toJSON(),
		accept: (answer) => pc.setRemoteDescription(answer),
		link,
		close: () => pc.close(),
	};
}

/** Answer an invite: returns the reply to show back to the device that made it. */
export async function answerInvite(offer: RTCSessionDescriptionInit): Promise<InviteSide> {
	const pc = new RTCPeerConnection({ iceServers: STUN });
	const link = channelLink(pc);
	await pc.setRemoteDescription(offer);
	await pc.setLocalDescription(await pc.createAnswer());
	await gathered(pc);
	return {
		description: pc.localDescription!.toJSON(),
		accept: async () => {},
		link,
		close: () => pc.close(),
	};
}
