import test from 'node:test';
import assert from 'node:assert/strict';
import { generateAudioModelText } from '../src/lib/server/generative-audio.js';
import { generateResponsesAudioText } from '../src/lib/server/responses-audio.js';

function wave(samples = 2) {
	const wav = Buffer.alloc(44 + samples * 2);
	wav.write('RIFF');
	wav.writeUInt32LE(wav.length - 8, 4);
	wav.write('WAVEfmt ', 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(16000, 24);
	wav.writeUInt32LE(32000, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write('data', 36);
	wav.writeUInt32LE(samples * 2, 40);
	return wav.toString('base64');
}

const selection = { provider: 'openai', model: 'gpt-6.3-astra' };
const args = (overrides = {}) => ({ model: selection.model, audio: { data: wave(), format: 'wav', sampleRate: 16000 }, instructions: 'Synthetic instructions.', task: 'transcription', ...overrides });
const completed = (text = '{"transcript":"No joint effusion."}') => ({
	status: 'completed', output: [
		{ type: 'reasoning', summary: [] },
		{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }
	]
});

function setup(t, handler) {
	const oldKey = process.env.OPENAI_API_KEY;
	process.env.OPENAI_API_KEY = 'synthetic-key';
	t.after(() => {
		if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
		else process.env.OPENAI_API_KEY = oldKey;
	});
	return t.mock.method(globalThis, 'fetch', handler);
}

for (const task of ['transcription', 'report']) {
	test(`Astra ${task} dispatches stateless inline WAV through Responses with independent reasoning`, async (t) => {
		const text = task === 'transcription' ? '{"transcript":"No joint effusion."}' : 'FINDINGS:\nNo joint effusion is present.';
		const mock = setup(t, async (url, options) => {
			assert.equal(url, 'https://api.openai.com/v1/responses');
			assert.equal(options.method, 'POST');
			assert.equal(options.redirect, 'error');
			assert.equal(options.headers.Authorization, 'Bearer synthetic-key');
			assert.ok(options.signal instanceof AbortSignal);
			const body = JSON.parse(options.body);
			assert.equal(body.model, selection.model);
			assert.equal(body.store, false);
			assert.equal(body.stream, false);
			assert.equal(body.background, false);
			assert.equal(body.previous_response_id, undefined);
			assert.equal(body.instructions, 'Synthetic instructions.');
			assert.deepEqual(body.reasoning, { effort: 'max' });
			assert.deepEqual(body.input[0].content[1], { type: 'input_audio', audio_url: `data:audio/wav;base64,${wave()}` });
			if (task === 'transcription') {
				assert.match(body.input[0].content[0].text, /verbatim.*original language/);
				assert.equal(body.text.format.type, 'json_schema');
				assert.equal(body.text.format.strict, true);
				assert.deepEqual(body.text.format.schema.required, ['transcript']);
				assert.equal(body.text.format.schema.additionalProperties, false);
			} else assert.deepEqual(body.text.format, { type: 'text' });
			return Response.json(completed(text));
		});
		assert.equal(await generateAudioModelText({ ...selection, reasoningEffort: 'max' }, wave(), 'Synthetic instructions.', task), text);
		assert.equal(mock.mock.callCount(), 1);
	});
}

test('Astra accepts exactly 20 minutes and omits default reasoning; rejects longer or malformed audio before fetch', async (t) => {
	const mock = setup(t, async (_url, options) => {
		assert.equal(JSON.parse(options.body).reasoning, undefined);
		return Response.json(completed());
	});
	await generateResponsesAudioText(args({ audio: { data: wave(1200 * 16000), format: 'wav', sampleRate: 16000 } }));
	for (const audio of [
		{ data: wave(1200 * 16000 + 1), format: 'wav', sampleRate: 16000 },
		{ data: 'A'.repeat(50 * 1024 * 1024), format: 'wav', sampleRate: 16000 },
		{ data: wave(), format: 'wav', sampleRate: 24000 },
		{ data: wave().slice(0, -4), format: 'wav', sampleRate: 16000 }
	]) await assert.rejects(generateResponsesAudioText(args({ audio })), /20 minutes|50 MiB|WAV/);
	assert.equal(mock.mock.callCount(), 1);
});

test('Astra rejects incomplete, refused, ambiguous and malformed output without retry', async (t) => {
	let result;
	const mock = setup(t, async () => Response.json(result));
	for (result of [
		{ ...completed(), status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } },
		{ ...completed(), error: { message: 'synthetic-private-content' } },
		{ status: 'completed' },
		{ status: 'completed', output: [...completed().output, completed().output[1]] },
		{ status: 'completed', output: [{ type: 'function_call', arguments: 'synthetic-private-content' }] },
		{ status: 'completed', output: [{ ...completed().output[1], status: 'incomplete' }] },
		{ status: 'completed', output: [{ ...completed().output[1], content: [{ type: 'refusal', refusal: 'synthetic-private-content' }] }] },
		...['', 'not json', '{"transcript":""}', '{"report":"Not a transcript"}', '{"transcript":"text","extra":1}', '[]'].map((text) => completed(text))
	]) {
		await assert.rejects(generateResponsesAudioText(args()), (error) => {
			assert.match(error.message, /^OpenAI Responses audio:/);
			assert.doesNotMatch(error.message, /synthetic-private-content/);
			return true;
		});
	}
	assert.equal(mock.mock.callCount(), 13);
});

test('Astra surfaces provider and network errors without echoing private provider bodies or falling back', async (t) => {
	let response;
	const mock = setup(t, async () => {
		if (response instanceof Error) throw response;
		return response;
	});
	for (response of [new Response('synthetic-private-content', { status: 429 }), new Response('not JSON'), new Error('synthetic-private-content')]) {
		await assert.rejects(generateResponsesAudioText(args()), (error) => {
			assert.match(error.message, /^OpenAI Responses audio:/);
			assert.doesNotMatch(error.message, /synthetic-private-content/);
			return true;
		});
	}
	assert.equal(mock.mock.callCount(), 3);
	delete process.env.OPENAI_API_KEY;
	await assert.rejects(generateResponsesAudioText(args()), /OPENAI_API_KEY/);
	assert.equal(mock.mock.callCount(), 3);
});
