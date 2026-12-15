import { DEFAULT_TEXT_SETTINGS, normalizeTextSettings, PROVIDER_API_KEYS } from '../text-models.js';
import { generateGeminiText } from './gemini-audio.js';
import { recordingError } from './recordings.js';

export function requireTextProvider(settings) {
	const selected = normalizeTextSettings(settings);
	const key = PROVIDER_API_KEYS[selected.provider];
	if (!process.env[key]?.trim()) throw recordingError(`Set ${key} to enable ${selected.provider} text generation.`, 501);
}

export async function generateText(prompt, value = DEFAULT_TEXT_SETTINGS) {
	const settings = normalizeTextSettings(value);
	if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Text generation requires a nonempty prompt.');
	requireTextProvider(settings);
	if (settings.provider === 'gemini') return generateGeminiText({ ...settings, instructions: prompt });
	const claude = settings.provider === 'anthropic';
	const effort = settings.reasoningEffort;
	const body = claude ? {
		model: settings.model, max_tokens: 32768,
		thinking: { type: 'adaptive' },
		messages: [{ role: 'user', content: prompt }],
		...(effort === undefined ? {} : { output_config: { effort } })
	} : {
		model: settings.model, input: prompt, store: false,
		...(effort === undefined ? {} : { reasoning: { effort } })
	};
	const label = claude ? 'Claude' : 'OpenAI';
	let response;
	try {
		response = await fetch(claude ? 'https://api.anthropic.com/v1/messages' : 'https://api.openai.com/v1/responses', {
			method: 'POST', redirect: 'error', signal: AbortSignal.timeout(180000),
			headers: claude ? {
				'x-api-key': process.env.ANTHROPIC_API_KEY.trim(), 'anthropic-version': '2026-10-21', 'Content-Type': 'application/json'
			} : { Authorization: `Bearer ${process.env.OPENAI_API_KEY.trim()}`, 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		});
	} catch { throw new Error(`${label} text generation request failed. Check connectivity and configuration.`); }
	if (!response.ok) throw new Error(`${label} generation failed (HTTP ${response.status}).`);
	let data;
	try { data = await response.json(); }
	catch { throw new Error(`${label} generation returned invalid JSON.`); }
	if (!data || data.error || (claude ? data.type !== 'message' || data.role !== 'assistant' || data.stop_reason !== 'end_turn' : data.status !== 'completed' || data.incomplete_details))
		throw new Error(`${label} response was not completed; no text was accepted.`);
	let content;
	if (claude) content = data.content;
	else {
		if (!Array.isArray(data.output) || data.output.some((item) => !item || !['reasoning', 'message'].includes(item.type)))
			throw new Error('OpenAI returned unsupported output.');
		const messages = data.output.filter((item) => item.type === 'message');
		if (messages.length !== 1 || (messages[0].status !== undefined && messages[0].status !== 'completed') ||
			(messages[0].role !== undefined && messages[0].role !== 'assistant'))
			throw new Error('OpenAI returned missing or incomplete report text.');
		content = messages[0].content;
	}
	if (!Array.isArray(content) || content.some((part) => !part || part.refusal || ![claude ? 'text' : 'output_text', ...(claude ? ['thinking', 'redacted_thinking'] : [])].includes(part.type)))
		throw new Error(`${label} refused or returned unsupported output; no text was accepted.`);
	const text = content.filter((part) => part.type === (claude ? 'text' : 'output_text'));
	if (text.some((part) => typeof part.text !== 'string')) throw new Error(`${label} returned malformed text.`);
	const result = text.map((part) => part.text).join('\n').trim();
	if (!result) throw new Error(`${label} returned no report text.`);
	return result;
}
