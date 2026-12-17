const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { join } = require('node:path');
const { after, test } = require('node:test');
const { pathToFileURL } = require('node:url');

const vscode = require('./vscode.cjs');
const vscodeUrl = pathToFileURL(join(__dirname, 'vscode.cjs')).href;
const hooks = registerHooks({
	resolve(specifier, context, nextResolve) {
		return specifier === 'vscode'
			? { url: vscodeUrl, shortCircuit: true }
			: nextResolve(specifier, context);
	},
});
after(() => hooks.deregister());

const { DeepSeekClient } = require('../out/client/core');
const { getPromptCacheUsage } = require('../out/client/usage');
const { MODEL_CATALOG_TTL_MS, OfficialModelCatalog } = require('../out/provider/catalog');
const { createReplayMarkerPart } = require('../out/provider/replay');
const { prepareChatRequest } = require('../out/provider/request');
const { resolveConversationSegment } = require('../out/provider/segment');
const { streamChatCompletion } = require('../out/provider/stream');

const baseUrl = 'https://api.deepseek.com';
const apiKey = 'catalog-test-key';
const nextModel = {
	id: 'deepseek-next',
	name: 'DeepSeek Next',
	context_window: 200_000,
	max_output_tokens: 80_000,
	input_modalities: ['text', 'image'],
	output_modalities: ['text'],
	effort: { supported_levels: ['low', 'max'], default_level: 'max' },
};

test('discovers and refreshes official models without mixing keys or replacing proxy mappings', async (t) => {
	let now = 1;
	t.mock.method(Date, 'now', () => now);
	const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
		assert.equal(url, `${baseUrl}/models`);
		assert.equal(options.redirect, 'error');
		if (options.headers.Authorization !== `Bearer ${apiKey}`) {
			return new Response(null, { status: 401 });
		}
		return Response.json({
			data: [
				{ id: 'deepseek-flash', name: 'Updated Flash' },
				{ ...nextModel, name: now === 1 ? 'DeepSeek Next' : 'DeepSeek Next Updated' },
				{ ...nextModel, id: 'image-only', output_modalities: ['image'] },
			],
		});
	});

	const catalog = new OfficialModelCatalog();
	const identity = (id) => id;
	const [models, parallel] = await Promise.all([
		catalog.getModels(`${baseUrl}/v1`, apiKey, identity),
		catalog.getModels(`${baseUrl}/v1`, apiKey, identity),
	]);
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(models, parallel);
	const next = models.find(({ id }) => id === nextModel.id);
	assert.equal(next.name, 'DeepSeek Next');
	assert.equal(next.maxInputTokens, 120_000);
	assert.equal(next.maxOutputTokens, 80_000);
	assert.deepEqual(next.capabilities.thinking.supportedEfforts, ['low', 'max']);
	assert.ok(next.capabilities.nativeImageInput);
	assert.ok(!models.some(({ id }) => id === 'image-only'));
	assert.equal(models.find(({ id }) => id === 'deepseek-flash').name, 'Updated Flash');

	now += MODEL_CATALOG_TTL_MS + 1;
	const mapped = await catalog.getModels(baseUrl, apiKey, (id) =>
		id === 'deepseek-flash' ? 'proxy-flash' : id,
	);
	assert.equal(mapped.find(({ id }) => id === nextModel.id).name, 'DeepSeek Next Updated');
	assert.equal(mapped.find(({ id }) => id === 'deepseek-flash').name, 'DeepSeek V4.1 Flash');
	const custom = await catalog.getModels('https://proxy.invalid', apiKey, identity);
	assert.ok(!custom.some(({ id }) => id === nextModel.id));
	assert.equal(fetch.mock.callCount(), 2);

	const rejected = await catalog.getModels(baseUrl, 'other-key', identity);
	assert.deepEqual(rejected, custom);
	assert.equal(fetch.mock.callCount(), 3);
	assert.ok(vscode.logs.some(({ level, text }) => level === 'warn' && text.includes('HTTP 401')));
});

test('uses discovered limits and keeps stable tools and full thinking history on the wire', async (t) => {
	t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [nextModel] }));
	vscode.settings.set('maxTokens', 100_000);
	vscode.settings.set('toolsLimit', 2);
	t.after(() => vscode.settings.clear());
	const messages = [
		{ role: 1, content: [new vscode.LanguageModelTextPart('Use the tools.')] },
		{
			role: 2,
			content: [
				new vscode.LanguageModelTextPart('An earlier answer without a tool call.'),
				createReplayMarkerPart({ reasoningText: 'original reasoning' }),
			],
		},
		{
			role: 2,
			content: [
				new vscode.LanguageModelToolCallPart('c1', 'z_tool', { item: 1 }),
				createReplayMarkerPart({ reasoningText: 'tool reasoning' }),
			],
		},
		{
			role: 1,
			content: [
				new vscode.LanguageModelTextPart('Also check this.'),
				new vscode.LanguageModelToolResultPart('c1', [new vscode.LanguageModelTextPart('Done')]),
			],
		},
	];
	const tools = ['z_tool', 'a_tool', 'over_budget'].map((name) => ({ name, description: name }));
	const options = {
		authManager: { getApiKey: async () => apiKey },
		modelCatalog: new OfficialModelCatalog(),
		modelInfo: { id: nextModel.id, maxOutputTokens: 200_000 },
		segment: resolveConversationSegment(messages),
		messages,
		token: cancellationToken(),
		cacheDiagnostics: { beginRequest: () => ({}) },
		getVisionDescriber: () => {
			throw new Error('Text requests do not need a vision proxy');
		},
	};
	const { request } = await prepareChatRequest({ ...options, options: { tools } });
	assert.equal(request.max_tokens, 80_000);
	assert.equal(request.reasoning_effort, 'max');
	assert.deepEqual(
		request.tools.map((tool) => tool.function.name),
		['a_tool', 'z_tool'],
	);
	assert.equal(request.messages[1].reasoning_content, 'original reasoning');
	assert.equal(request.messages[2].reasoning_content, 'tool reasoning');
	assert.deepEqual(request.messages.slice(3), [
		{ role: 'tool', content: 'Done', tool_call_id: 'c1' },
		{ role: 'user', content: [{ type: 'text', text: 'Also check this.' }] },
	]);
	const reordered = await prepareChatRequest({
		...options,
		options: { tools: [tools[1], tools[0], tools[2]] },
	});
	assert.deepEqual(reordered.request, request);

	const required = await prepareChatRequest({
		...options,
		options: { tools, toolMode: vscode.LanguageModelChatToolMode.Required },
	});
	assert.deepEqual(required.request.thinking, { type: 'disabled' });
	assert.equal(required.request.tool_choice, 'required');
	assert.ok(required.request.messages.every((message) => !('reasoning_content' in message)));
	const noTools = await prepareChatRequest({ ...options, options: {} });
	assert.deepEqual(noTools.request.thinking, { type: 'enabled' });
	assert.ok(noTools.request.messages.every((message) => !('reasoning_content' in message)));
});

test('streams interleaved calls in index order and reports final API usage once', async (t) => {
	const stats = {
		prompt_tokens: 100,
		completion_tokens: 20,
		total_tokens: 120,
		prompt_cache_hit_tokens: 60,
		prompt_cache_miss_tokens: 40,
		completion_tokens_details: { reasoning_tokens: 10 },
	};
	t.mock.method(globalThis, 'fetch', async (_url, init) => {
		assert.deepEqual(JSON.parse(init.body).stream_options, { include_usage: true });
		return new Response(
			[
				': keep-alive\r\n\r\n',
				sse({ tool_calls: [{ index: 1, function: { arguments: '{"q":' } }] }),
				sse(
					{
						reasoning_content: 'reason',
						tool_calls: [
							{ index: 0, id: 'c1', function: { name: 'first', arguments: '{}' } },
							{ index: 1, id: 'c2', function: { name: 'second', arguments: '"text"}' } },
						],
					},
					null,
					{ ...stats, total_tokens: 1 },
				),
				sse({}, 'tool_calls', stats),
				'data:[DONE]',
			].join(''),
		);
	});
	const parts = [];
	const usages = [];
	await streamChatCompletion({
		prepared: {
			client: new DeepSeekClient(baseUrl, apiKey),
			request: { model: nextModel.id, messages: [], stream: true },
			totalRequestChars: 400,
			trailingToolResultIds: [],
			requestKind: 'chat',
			cacheDiagnostics: {
				onUsage: (usage) => usages.push(usage),
				onDone: () => {},
				onReplayMarkerReport: () => {},
			},
		},
		progress: { report: (part) => parts.push(part) },
		token: cancellationToken(),
		getCharsPerToken: () => 4,
		setCharsPerToken: () => {},
	});
	assert.deepEqual(usages, [stats]);
	assert.deepEqual(
		parts
			.filter((part) => part instanceof vscode.LanguageModelToolCallPart)
			.map(({ callId, name, input }) => [callId, name, input]),
		[
			['c1', 'first', {}],
			['c2', 'second', { q: 'text' }],
		],
	);
	const usagePart = parts.find(({ mimeType }) => mimeType === 'usage');
	assert.deepEqual(JSON.parse(Buffer.from(usagePart.data).toString('utf8')), {
		prompt_tokens: 100,
		completion_tokens: 20,
		total_tokens: 120,
		prompt_tokens_details: { cached_tokens: 60 },
		completion_tokens_details: { reasoning_tokens: 10 },
	});
});

test('distinguishes an explicit cache miss from missing cache data and handles compatible usage', () => {
	const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
	assert.deepEqual(getPromptCacheUsage(usage), { hit: undefined, miss: undefined });
	assert.deepEqual(
		getPromptCacheUsage({
			...usage,
			prompt_cache_hit_tokens: 0,
			prompt_tokens_details: { cached_tokens: 65 },
		}),
		{ hit: 0, miss: 100 },
	);
	assert.deepEqual(
		getPromptCacheUsage({ ...usage, prompt_tokens_details: { cached_tokens: 65 } }),
		{ hit: 65, miss: 35 },
	);
	assert.deepEqual(getPromptCacheUsage({ ...usage, prompt_cache_miss_tokens: 10 }), {
		hit: 90,
		miss: 10,
	});
});

test('never dispatches a tool from a truncated or incomplete stream', async (t) => {
	const delta = sse({
		tool_calls: [{ index: 0, id: 'c1', function: { name: 'tool', arguments: '{}' } }],
	});
	for (const [body, message] of [
		[delta, /ended before completion/],
		[delta + sse({}, 'length') + 'data: [DONE]\n\n', /complete tool calls/],
		[delta + 'data: {invalid}\n\n', /invalid streaming data/],
	]) {
		await t.test(message.source, async (t) => {
			const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(body));
			await assert.rejects(sendChat(), message);
			assert.equal(fetch.mock.callCount(), 1);
		});
	}
});

test('honors Retry-After before streaming, but does not retry bad requests or too early', async (t) => {
	const statuses = [
		new Response(null, { status: 429, headers: { 'Retry-After': '0' } }),
		new Response(sse({ content: 'ok' }, 'stop') + 'data: [DONE]\n\n'),
		new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
		Response.json({ error: { message: 'invalid parameters' } }, { status: 422 }),
	];
	const fetch = t.mock.method(globalThis, 'fetch', async () => statuses.shift());
	assert.equal(await sendChat(), 'ok');
	assert.equal(fetch.mock.callCount(), 2);
	await assert.rejects(sendChat(), { status: 429 });
	await assert.rejects(sendChat(), {
		status: 422,
		userDetail: 'Server message: invalid parameters',
	});
	assert.equal(fetch.mock.callCount(), 4);
});

test('cancellation during the retry wait does not send another request', async (t) => {
	let cancel;
	const token = {
		isCancellationRequested: false,
		onCancellationRequested(handler) {
			cancel = () => {
				token.isCancellationRequested = true;
				handler();
			};
			return { dispose() {} };
		},
	};
	const body = new ReadableStream({
		cancel: () => {
			setImmediate(cancel);
		},
	});
	const fetch = t.mock.method(
		globalThis,
		'fetch',
		async () => new Response(body, { status: 429, headers: { 'Retry-After': '5' } }),
	);
	await sendChat(token);
	assert.ok(token.isCancellationRequested);
	assert.equal(fetch.mock.callCount(), 1);
});

function sse(delta, finishReason = null, usage = null) {
	return `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }], usage })}\n\n`;
}

function cancellationToken() {
	return { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
}

async function sendChat(token) {
	let content = '';
	await new DeepSeekClient(baseUrl, apiKey).streamChatCompletion(
		{ model: nextModel.id, messages: [], stream: true },
		{
			onContent: (text) => {
				content += text;
			},
			onThinking: () => {},
			onToolCall: () => assert.fail('Unexpected tool call'),
			onDone: () => {},
			onError: (error) => {
				throw error;
			},
		},
		token,
	);
	return content;
}
