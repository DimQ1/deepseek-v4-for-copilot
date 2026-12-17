import type { CancellationToken } from 'vscode';
import { t } from '../i18n';
import { safeStringify } from '../json';
import { logger } from '../logger';
import type {
	DeepSeekRequest,
	DeepSeekStreamChunk,
	DeepSeekToolCall,
	DeepSeekUsage,
	StreamCallbacks,
} from '../types';
import { createHttpError, formatRequestError, normalizeRequestError } from './error';

// DeepSeek error codes documented as "retry after a brief wait": 429 (rate
// limit / concurrency), 500 (server error), 503 (overloaded). One retry is
// enough to absorb transient spikes without masking real outages.
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 503]);
const MAX_HTTP_RETRIES = 1;
const DEFAULT_RETRY_DELAY_MS = 1_500;
const MAX_RETRY_DELAY_MS = 10_000;

/**
 * Lightweight SSE-streaming DeepSeek API client.
 * No external dependencies — uses Node's built-in fetch.
 */
export class DeepSeekClient {
	constructor(
		private readonly baseUrl: string,
		private readonly apiKey: string,
		private readonly requestHeaders: Readonly<Record<string, string>> = {},
	) {}

	/**
	 * POST the request, retrying once on transient HTTP failures before any
	 * response body has been consumed. Never retries after streaming started.
	 */
	private async fetchWithRetry(
		body: string,
		headers: Headers,
		signal: AbortSignal,
		request: DeepSeekRequest,
	): Promise<Response> {
		for (let attempt = 0; ; attempt += 1) {
			const response = await fetch(`${this.baseUrl}/chat/completions`, {
				method: 'POST',
				headers,
				body,
				signal,
			});

			if (response.ok) {
				return response;
			}
			if (
				attempt >= MAX_HTTP_RETRIES ||
				!RETRYABLE_HTTP_STATUSES.has(response.status) ||
				signal.aborted
			) {
				throw await createHttpError(response, { baseUrl: this.baseUrl, request });
			}

			const delayMs = resolveRetryDelayMs(response.headers.get('retry-after'));
			if (delayMs > MAX_RETRY_DELAY_MS) {
				throw await createHttpError(response, { baseUrl: this.baseUrl, request });
			}
			logger.warn(
				`DeepSeek API returned HTTP ${response.status}; retrying in ${delayMs}ms (attempt ${attempt + 1}/${MAX_HTTP_RETRIES})`,
			);
			await response.body?.cancel();
			await sleep(delayMs, signal);
			signal.throwIfAborted();
		}
	}

	/**
	 * Stream a chat completion from the DeepSeek API.
	 * Parses SSE chunks and dispatches callbacks for content, thinking, and tool calls.
	 */
	async streamChatCompletion(
		request: DeepSeekRequest,
		callbacks: StreamCallbacks,
		cancellationToken?: CancellationToken,
	): Promise<void> {
		const controller = new AbortController();
		const cancelListener = cancellationToken?.onCancellationRequested(() => {
			controller.abort();
		});
		if (cancellationToken?.isCancellationRequested) {
			controller.abort();
		}

		try {
			// Request usage stats in streaming responses so we can calibrate token counting.
			const requestBody = {
				...request,
				stream_options: { include_usage: true },
			};

			const headers = new Headers({
				'Content-Type': 'application/json',
				Authorization: `Bearer ${this.apiKey}`,
			});
			for (const [name, value] of Object.entries(this.requestHeaders)) {
				headers.set(name, value);
			}

			const response = await this.fetchWithRetry(
				safeStringify(requestBody),
				headers,
				controller.signal,
				request,
			);

			if (!response.body) {
				throw new Error('No response body received');
			}

			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			let latestUsage: DeepSeekUsage | undefined;
			let finishReason: string | null = null;
			let sawDone = false;
			const pendingToolCalls = new Map<number, PendingToolCall>();

			while (!sawDone) {
				const { done, value } = await reader.read();
				controller.signal.throwIfAborted();
				buffer += decoder.decode(value, { stream: !done });

				const lines = buffer.split('\n');
				buffer = done ? '' : (lines.pop() ?? '');

				for (const line of lines) {
					if (!line.startsWith('data:')) {
						continue;
					}

					const data = line.slice(5).trim();
					if (data === '[DONE]') {
						sawDone = true;
						break;
					}
					if (!data) {
						continue;
					}
					const chunk = parseStreamChunk(data);
					const choice = chunk.choices?.[0];
					latestUsage = chunk.usage ?? latestUsage;
					finishReason = choice?.finish_reason ?? finishReason;
					const delta = choice?.delta;
					if (delta?.reasoning_content) {
						callbacks.onThinking(delta.reasoning_content);
					}
					if (delta?.content) {
						callbacks.onContent(delta.content);
					}
					for (const call of delta?.tool_calls ?? []) {
						appendToolCallDelta(pendingToolCalls, call);
					}
				}
				if (done) {
					break;
				}
			}

			reportFinalUsage(callbacks, latestUsage);
			if (!sawDone && !finishReason) {
				throw new Error(t('error.stream.interrupted'));
			}
			if (
				finishReason === 'aborted' ||
				finishReason === 'content_filter' ||
				finishReason === 'insufficient_system_resource'
			) {
				throw new Error(t('error.stream.finishReason', finishReason));
			}
			if (pendingToolCalls.size || finishReason === 'tool_calls') {
				if (finishReason !== 'tool_calls' && finishReason !== 'stop') {
					throw new Error(t('error.stream.toolCallsIncomplete'));
				}
				for (const call of finalizeToolCalls(pendingToolCalls)) {
					callbacks.onToolCall(call);
				}
			}
			callbacks.onDone();
		} catch (error) {
			if (isAbortError(error) && cancellationToken?.isCancellationRequested) {
				return;
			}
			const normalizedError = normalizeRequestError(error, { baseUrl: this.baseUrl, request });
			logger.error('DeepSeek request failed:', formatRequestError(normalizedError));
			callbacks.onError(normalizedError);
		} finally {
			controller.abort();
			cancelListener?.dispose();
		}
	}
}

type ToolCallDelta = NonNullable<
	DeepSeekStreamChunk['choices'][number]['delta']['tool_calls']
>[number];

interface PendingToolCall {
	id?: string;
	name: string;
	arguments: string;
}

function parseStreamChunk(data: string): DeepSeekStreamChunk {
	let chunk: DeepSeekStreamChunk;
	try {
		chunk = JSON.parse(data);
	} catch {
		throw new Error(t('error.stream.invalidChunk'));
	}
	if (
		!chunk ||
		typeof chunk !== 'object' ||
		(!Array.isArray(chunk.choices) && !chunk.usage && !chunk.error)
	) {
		throw new Error(t('error.stream.invalidChunk'));
	}
	if (chunk.error) {
		throw new Error(t('error.stream.finishReason', chunk.error.message ?? 'error'));
	}
	return chunk;
}

function appendToolCallDelta(pending: Map<number, PendingToolCall>, delta: ToolCallDelta): void {
	if (!Number.isSafeInteger(delta.index) || delta.index < 0) {
		throw new Error(t('error.stream.toolCallsIncomplete'));
	}
	const call = pending.get(delta.index) ?? { name: '', arguments: '' };
	if (delta.id && call.id && call.id !== delta.id) {
		throw new Error(t('error.stream.toolCallsIncomplete'));
	}
	call.id ??= delta.id || undefined;
	call.name += delta.function?.name ?? '';
	call.arguments += delta.function?.arguments ?? '';
	pending.set(delta.index, call);
}

function finalizeToolCalls(pending: Map<number, PendingToolCall>): DeepSeekToolCall[] {
	const ids = new Set<string>();
	if (pending.size === 0) {
		throw new Error(t('error.stream.toolCallsIncomplete'));
	}
	return [...pending.keys()]
		.sort((a, b) => a - b)
		.map((index) => {
			const call = pending.get(index);
			if (!call?.id || !call.name || ids.has(call.id)) {
				throw new Error(t('error.stream.toolCallsIncomplete'));
			}
			ids.add(call.id);
			return {
				id: call.id,
				type: 'function',
				function: { name: call.name, arguments: call.arguments },
			};
		});
}

function reportFinalUsage(callbacks: StreamCallbacks, usage: DeepSeekUsage | undefined): void {
	if (!usage || !callbacks.onUsage) {
		return;
	}
	callbacks.onUsage(usage);
}

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === 'AbortError';
}

function resolveRetryDelayMs(retryAfterHeader: string | null): number {
	if (!retryAfterHeader) {
		return DEFAULT_RETRY_DELAY_MS;
	}
	const value = retryAfterHeader.trim();
	if (/^\d+(?:\.\d+)?$/.test(value)) {
		return Math.ceil(Number(value) * 1000);
	}
	const date = Date.parse(value);
	if (Number.isFinite(date)) {
		return Math.max(date - Date.now(), 0);
	}
	return DEFAULT_RETRY_DELAY_MS;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const timer = setTimeout(finish, ms);
		signal.addEventListener('abort', finish, { once: true });

		function finish(): void {
			clearTimeout(timer);
			signal.removeEventListener('abort', finish);
			resolve();
		}
	});
}
