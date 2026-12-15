import { error, fail, redirect } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { DEFAULT_REPORT_GENERATION_SETTINGS, REPORT_GENERATION_MODES, normalizeReportGenerationSettings } from '$lib/report-generation-models.js';
import { getReportGenerationSettings, setReportGenerationSettings } from '$lib/server/report-generation-settings.js';
import { DEFAULT_GPT_AUDIO_SETTINGS, normalizeGptAudioSettings } from '$lib/gpt-audio-settings.js';
import { getGptAudioSettings, setGptAudioSettings } from '$lib/server/gpt-audio-settings.js';
import { reasoningEffortFromForm } from '$lib/reasoning-effort.js';
import { DEFAULT_TRANSCRIPTION_SETTINGS, normalizeTranscriptionSettings } from '$lib/transcription-models.js';
import { getTranscriptionSettings, setTranscriptionSettings } from '$lib/server/transcription-settings.js';
import { normalizeTextSettings } from '$lib/text-models.js';

function requireAdmin(locals) {
	if (!locals.user) throw redirect(302, '/login');
	if (locals.user.role !== 'admin') throw error(403, 'Forbidden');
}

export function load({ locals }) {
	requireAdmin(locals);
	const db = getDb();
	let settings;
	let recoveryWarning = null;
	try {
		settings = getReportGenerationSettings(db);
	} catch (caught) {
		if (caught.message !== 'Saved reporting settings are invalid. Ask an administrator to save them again.') throw caught;
		settings = { ...DEFAULT_REPORT_GENERATION_SETTINGS };
		recoveryWarning = 'Saved reporting settings are invalid. The default is shown for recovery only. Select a mode and Save to repair them; nothing has been overwritten.';
	}
	let gptAudioSettings;
	let gptAudioRecoveryWarning = null;
	try {
		gptAudioSettings = getGptAudioSettings(db);
	} catch (caught) {
		if (caught.message !== 'Saved GPT Audio settings are invalid. Ask an administrator to save them again.') throw caught;
		gptAudioSettings = { ...DEFAULT_GPT_AUDIO_SETTINGS };
		gptAudioRecoveryWarning = 'Saved audio threshold and fallback settings are invalid. Defaults are shown for recovery only. Save audio threshold & fallback to repair them; nothing has been overwritten.';
	}
	let transcriptionSettings;
	let transcriptionRecoveryWarning = null;
	try { transcriptionSettings = getTranscriptionSettings(db); }
	catch (caught) {
		if (caught.message !== 'Saved transcription settings are invalid. Ask an administrator to save them again.') throw caught;
		transcriptionSettings = { ...DEFAULT_TRANSCRIPTION_SETTINGS };
		transcriptionRecoveryWarning = 'Saved transcription settings are invalid (Astra audio is now direct-report-only). Defaults are shown for recovery only. Save settings to repair them; nothing has been overwritten.';
	}
	return {
		settings,
		transcriptionSettings,
		transcriptionRecoveryWarning,
		recoveryWarning,
		gptAudioSettings,
		gptAudioRecoveryWarning,
		configured: { openai: Boolean(process.env.OPENAI_API_KEY), elevenlabs: Boolean(process.env.ELEVENLABS_API_KEY), gemini: Boolean(process.env.GEMINI_API_KEY), anthropic: Boolean(process.env.ANTHROPIC_API_KEY) }
	};
}

export const actions = {
	default: async (event) => {
		requireAdmin(event.locals);
		const form = await event.request.formData();
		if (form.get('section') === 'gpt_audio') {
			let gptAudioSettings;
			try {
				const limit = form.get('limitSeconds');
				const substitute = form.get('substitute');
				if (form.getAll('limitSeconds').length !== 1 || form.getAll('substitute').length !== 1 ||
					typeof limit !== 'string' || !/^\d+$/.test(limit) || typeof substitute !== 'string') throw new Error();
				const pair = substitute.split(':');
				if (substitute !== '' && pair.length !== 2) throw new Error();
				gptAudioSettings = normalizeGptAudioSettings({
					limitSeconds: Number(limit),
					substitute: substitute === '' ? null : { provider: pair[0], model: pair[1] }
				});
			} catch {
				return fail(400, { section: 'gpt_audio', error: 'Select a valid GPT Audio duration limit and dedicated transcription substitute.' });
			}
			try {
				setGptAudioSettings(getDb(), gptAudioSettings);
			} catch {
				return fail(500, { section: 'gpt_audio', error: 'Unable to save GPT Audio settings. Try again.' });
			}
			return { section: 'gpt_audio', success: true, gptAudioSettings };
		}
		const mode = form.get('mode');
		if (!REPORT_GENERATION_MODES.some((entry) => entry.id === mode)) {
			return fail(400, { error: 'Select a supported reporting mode.' });
		}
		let settings;
		let transcriptionSettings;
		try {
			if (form.getAll('mode').length !== 1) throw new Error();
			const legacy = !form.has('provider') && !form.has('model');
			if (!legacy && (form.getAll('provider').length !== 1 || form.getAll('model').length !== 1)) throw new Error();
			settings = normalizeReportGenerationSettings({
				...(legacy ? { mode } : { mode, provider: form.get('provider'), model: form.get('model') }),
				reasoningEffort: reasoningEffortFromForm(form),
				textReasoningEffort: reasoningEffortFromForm(form, 'textReasoningEffort'),
				...Object.fromEntries(['reportText', 'extraction', 'template'].filter((prefix) =>
					['Provider', 'Model', 'ReasoningEffort'].some((suffix) => form.has(`${prefix}${suffix}`)))
					.map((prefix) => [`${prefix === 'reportText' ? 'text' : prefix}Settings`, normalizeTextSettings(selectionFromForm(form, prefix))]))
			});
			if (['Provider', 'Model', 'ReasoningEffort'].some((suffix) => form.has(`transcription${suffix}`)))
				transcriptionSettings = normalizeTranscriptionSettings(selectionFromForm(form, 'transcription'));
		} catch {
			return fail(400, { error: 'Select supported providers, models and thinking efforts for each task.' });
		}
		try {
			const db = getDb();
			if (transcriptionSettings) db.transaction(() => {
				setReportGenerationSettings(db, settings);
				setTranscriptionSettings(db, transcriptionSettings);
			})();
			else setReportGenerationSettings(db, settings);
		} catch {
			return fail(500, { error: 'Unable to save reporting settings. Try again.' });
		}
		return { success: true, settings, ...(transcriptionSettings ? { transcriptionSettings } : {}) };
	}
};

function selectionFromForm(form, prefix) {
	for (const suffix of ['Provider', 'Model']) {
		if (form.getAll(`${prefix}${suffix}`).length !== 1 || typeof form.get(`${prefix}${suffix}`) !== 'string')
			throw new Error('Select each provider and model once.');
	}
	return { provider: form.get(`${prefix}Provider`), model: form.get(`${prefix}Model`), reasoningEffort: reasoningEffortFromForm(form, `${prefix}ReasoningEffort`) };
}
