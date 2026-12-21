/** The worker's side of `WorkerClient`: answers each request, or reports why it failed. */

export type Reply =
	| { id: number; ok: true; result: unknown }
	| { id: number; ok: false; error: string }
	| { id: number; progress: number };

export function serve<Request>(
	handle: (request: Request, id: number, progress: (share: number) => void) => unknown,
): void {
	self.addEventListener('message', async (event: MessageEvent<{ id: number; request: Request }>) => {
		const { id, request } = event.data;
		const progress = (share: number) => self.postMessage({ id, progress: share } satisfies Reply);
		let reply: Reply;
		try {
			reply = { id, ok: true, result: await handle(request, id, progress) };
		} catch (err) {
			reply = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
		}
		self.postMessage(reply);
	});
}
