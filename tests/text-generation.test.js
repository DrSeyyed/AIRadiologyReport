import test from 'node:test';
import assert from 'node:assert/strict';
import { generateText } from '../src/lib/server/text-generation.js';
import { TEXT_MODEL_PROVIDERS, PROVIDER_API_KEYS } from '../src/lib/text-models.js';

const prompt = 'Synthetic task input, not patient data.';
const answer = 'Synthetic generated text.';
const secret = 'synthetic-secret-never-in-errors';
const selections = TEXT_MODEL_PROVIDERS.flatMap((provider) => provider.models.map((model) => ({ provider: provider.id, model: model.id })));
const completed = (provider) => provider === 'anthropic'
	? { type: 'message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'Not part of output' }, { type: 'text', text: answer }] }
	: provider === 'gemini'
		? { status: 'completed', steps: [{ type: 'thought', content: [] }, { type: 'model_output', content: [{ type: 'text', text: answer }] }] }
		: { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answer }] }] };

function credentials(t) {
	const prior = Object.fromEntries(Object.values(PROVIDER_API_KEYS).map((key) => [key, process.env[key]]));
	for (const key of Object.values(PROVIDER_API_KEYS)) process.env[key] = secret;
	t.after(() => { for (const [key, value] of Object.entries(prior)) {
		if (value === undefined) delete process.env[key]; else process.env[key] = value;
	} });
}

test('all selectable text models use their exact provider protocol and independent optional effort', async (t) => {
	credentials(t);
	let expected;
	const calls = [];
	t.mock.method(globalThis, 'fetch', async (url, options) => {
		const body = JSON.parse(options.body);
		calls.push({ url, options, body });
		return Response.json(completed(expected.provider));
	});
	for (const selection of selections) for (const reasoningEffort of [undefined, 'high']) {
		expected = { ...selection, ...(reasoningEffort ? { reasoningEffort } : {}) };
		assert.equal(await generateText(prompt, expected), answer);
		const { url, options, body } = calls.at(-1);
		assert.equal(body.model, expected.model);
		assert.equal(options.redirect, 'error');
		assert.ok(options.signal instanceof AbortSignal);
		assert.ok(!options.body.includes(secret));
		if (selection.provider === 'anthropic') {
			assert.equal(url, 'https://api.anthropic.com/v1/messages');
			assert.equal(options.headers['x-api-key'], secret);
			assert.equal(options.headers['anthropic-version'], '2026-10-21');
			assert.deepEqual(body.messages, [{ role: 'user', content: prompt }]);
			assert.deepEqual(body.thinking, { type: 'adaptive' });
			assert.equal(body.output_config?.effort, reasoningEffort);
			assert.equal(body.max_tokens, 32768);
		} else if (selection.provider === 'gemini') {
			assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
			assert.equal(options.headers['x-goog-api-key'], secret);
			assert.equal(options.headers['Api-Revision'], '2026-05-20');
			assert.equal(body.input, prompt);
			assert.equal(body.system_instruction, undefined);
			assert.equal(body.store, false);
			assert.equal(body.previous_interaction_id, undefined);
			assert.equal(body.generation_config.thinking_level, reasoningEffort);
		} else {
			assert.equal(url, 'https://api.openai.com/v1/responses');
			assert.equal(options.headers.Authorization, `Bearer ${secret}`);
			assert.equal(body.input, prompt);
			assert.equal(body.store, false);
			assert.equal(body.reasoning?.effort, reasoningEffort);
		}
	}
	assert.equal(calls.length, selections.length * 2);
});

test('incomplete, refused, non-text and malformed provider outputs are rejected without leaking content', async (t) => {
	credentials(t);
	let response;
	t.mock.method(globalThis, 'fetch', async () => Response.json(response));
	for (const provider of ['openai', 'anthropic', 'gemini']) {
		const selection = selections.find((entry) => entry.provider === provider);
		const invalid = provider === 'openai' ? [
			{ ...completed(provider), status: 'incomplete', incomplete_details: { reason: secret } },
			{ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: secret }] }] },
			{ status: 'completed', output: [{ type: 'function_call', arguments: secret }] },
			{ status: 'completed', output: [{ type: 'message', role: 'user', content: [{ type: 'output_text', text: secret }] }] },
			{ status: 'completed', output: [...completed(provider).output, ...completed(provider).output] },
			{ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 1 }] }] }
		] : provider === 'anthropic' ? [
			{ ...completed(provider), stop_reason: 'max_tokens' },
			{ ...completed(provider), stop_reason: 'refusal' },
			{ ...completed(provider), role: 'user' },
			{ ...completed(provider), content: [{ type: 'tool_use', input: secret }] },
			{ ...completed(provider), content: [{ type: 'text', text: 1 }] },
			{ ...completed(provider), content: [{ type: 'thinking', thinking: secret }] }
		] : [
			{ ...completed(provider), status: 'in_progress' },
			{ ...completed(provider), continuation_token: secret },
			{ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image', data: secret }] }] }
		];
		for (response of [null, {}, ...invalid]) await assert.rejects(generateText(prompt, selection), (error) => !error.message.includes(secret));
	}
});

test('missing credentials and invalid selections fail before sending; provider errors never retry or leak bodies', async (t) => {
	credentials(t);
	const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: secret }, { status: 429 }));
	for (const selection of selections.filter((entry, index) => index === selections.findIndex((other) => other.provider === entry.provider))) {
		delete process.env[PROVIDER_API_KEYS[selection.provider]];
		await assert.rejects(generateText(prompt, selection), /API_KEY/);
		process.env[PROVIDER_API_KEYS[selection.provider]] = secret;
	}
	await assert.rejects(generateText(prompt, { provider: 'anthropic', model: 'gpt-6.1-sol' }));
	await assert.rejects(generateText('', selections[0]));
	assert.equal(mock.mock.callCount(), 0);
	for (const provider of ['openai', 'anthropic', 'gemini']) {
		const selection = selections.find((entry) => entry.provider === provider);
		const before = mock.mock.callCount();
		await assert.rejects(generateText(prompt, selection), (error) => /429/.test(error.message) && !error.message.includes(secret));
		assert.equal(mock.mock.callCount(), before + 1);
	}
	mock.mock.mockImplementation(async () => { throw new Error(secret); });
	await assert.rejects(generateText(prompt, selections[0]), (error) => !error.message.includes(secret));
	mock.mock.mockImplementation(async () => new Response(secret));
	await assert.rejects(generateText(prompt, selections[0]), (error) => !error.message.includes(secret));
});
