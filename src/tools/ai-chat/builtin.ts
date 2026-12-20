/**
 * Chrome's built-in model (Gemini Nano) through the Prompt API, where the browser has it. Chrome
 * downloads and runs the model itself; prompts stay on the device.
 * https://developer.chrome.com/docs/ai/prompt-api
 */

interface Session {
	promptStreaming(input: string, options?: { signal?: AbortSignal }): ReadableStream<string>;
	destroy(): void;
	contextWindow?: number;
	inputQuota?: number;
}

interface LanguageModelStatic {
	availability(options?: object): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
	create(options?: object): Promise<Session>;
}

const api = (): LanguageModelStatic | undefined =>
	(globalThis as unknown as { LanguageModel?: LanguageModelStatic }).LanguageModel;

const OPTIONS = {
	expectedInputs: [{ type: 'text', languages: ['en'] }],
	expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

/** Whether this browser has a built-in model: undefined when it has no Prompt API at all. */
export async function builtinAvailability(): Promise<string | undefined> {
	const LanguageModel = api();
	if (!LanguageModel) return undefined;
	try {
		return await LanguageModel.availability(OPTIONS);
	} catch {
		return 'unavailable';
	}
}

/** Download the model if needed and report its context window, in tokens. */
export async function prepareBuiltin(onProgress: (fraction: number) => void): Promise<number> {
	const LanguageModel = api();
	if (!LanguageModel)
		throw new Error('This browser has no built-in AI model. Try Chrome on a desktop computer.');
	const session = await LanguageModel.create({
		...OPTIONS,
		monitor(m: EventTarget) {
			m.addEventListener('downloadprogress', (e) => onProgress((e as Event & { loaded: number }).loaded));
		},
	});
	const size = session.contextWindow ?? session.inputQuota ?? 6144;
	session.destroy();
	return size;
}

/** Answer one turn: a fresh session with the system prompt and history, then the new prompt. */
export async function builtinGenerate(
	messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
	signal: AbortSignal,
	onText: (text: string) => void,
): Promise<string> {
	const LanguageModel = api();
	if (!LanguageModel) throw new Error('This browser has no built-in AI model.');
	const last = messages.at(-1)!;
	const session = await LanguageModel.create({ ...OPTIONS, initialPrompts: messages.slice(0, -1), signal });
	let text = '';
	try {
		const stream = session.promptStreaming(last.content, { signal });
		for await (const chunk of stream as unknown as AsyncIterable<string>) {
			text += chunk;
			onText(text);
		}
	} catch (error) {
		if (!signal.aborted) {
			if ((error as Error)?.name === 'QuotaExceededError') {
				throw new Error(
					'The question and files are too long for Chrome’s built-in model. Lower the context size or attach less.',
				);
			}
			throw error;
		}
	} finally {
		session.destroy();
	}
	return text;
}
