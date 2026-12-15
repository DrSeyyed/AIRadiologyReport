import { reasoningSettings, TEXT_REPORT_MODEL } from './reasoning-effort.js';

export const TEXT_MODEL_PROVIDERS = [
	{ id: 'openai', label: 'OpenAI', models: [
		{ id: TEXT_REPORT_MODEL, label: 'GPT 6.1 Sol' },
		{ id: 'gpt-6.3-astra', label: 'GPT 6.3 Astra' }
	] },
	{ id: 'gemini', label: 'Google Gemini', models: [
		{ id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
		{ id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
		{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
		{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }
	] },
	{ id: 'anthropic', label: 'Anthropic Claude', models: [
		{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
		{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
		{ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
		{ id: 'claude-fable-5-2', label: 'Claude Fable 5.2' }
	] }
];
export const DEFAULT_TEXT_SETTINGS = { provider: 'openai', model: TEXT_REPORT_MODEL };
export const PROVIDER_API_KEYS = { openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', elevenlabs: 'ELEVENLABS_API_KEY' };

export function normalizeTextSettings(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value) ||
		Object.keys(value).some((key) => !['provider', 'model', 'reasoningEffort'].includes(key)) ||
		!TEXT_MODEL_PROVIDERS.some((provider) => provider.id === value.provider && provider.models.some((model) => model.id === value.model)))
		throw new Error('Select a supported text provider and model.');
	return { provider: value.provider, model: value.model, ...reasoningSettings(value, value.reasoningEffort) };
}

export function taskTextSettings(settings, task = 'report') {
	const field = { report: 'textSettings', extraction: 'extractionSettings', template: 'templateSettings' }[task];
	if (!field) throw new Error('Select a supported text task.');
	return normalizeTextSettings(settings?.[field] ?? {
		...DEFAULT_TEXT_SETTINGS,
		...(task !== 'template' ? reasoningSettings(DEFAULT_TEXT_SETTINGS, settings?.textReasoningEffort) : {})
	});
}
