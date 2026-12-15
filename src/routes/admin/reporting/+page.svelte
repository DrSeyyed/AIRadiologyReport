<script>
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import ModelSettingsFields from '$lib/components/ModelSettingsFields.svelte';
	import { TRANSCRIPTION_PROVIDERS } from '$lib/transcription-models.js';
	import { TEXT_MODEL_PROVIDERS, taskTextSettings } from '$lib/text-models.js';
	import { REPORT_GENERATION_MODES } from '$lib/report-generation-models.js';
	import { AUDIO_MODEL_PROVIDERS } from '$lib/audio-models.js';
	import { reasoningEfforts } from '$lib/reasoning-effort.js';
	import { GPT_AUDIO_SUBSTITUTES, MAX_GPT_AUDIO_LIMIT_SECONDS } from '$lib/gpt-audio-settings.js';

	let { data, form } = $props();
	let selection = $state(null);
	let modelSelection = $state(null);
	let saved = $derived(form?.settings ?? data.settings);
	let provider = $derived(modelSelection?.provider ?? saved.provider);
	let model = $derived(modelSelection?.model ?? saved.model);
	let models = $derived(AUDIO_MODEL_PROVIDERS.find((entry) => entry.id === provider).models);
	let efforts = $derived(reasoningEfforts({ provider, model }));
	let effort = $derived((modelSelection ? modelSelection.reasoningEffort : saved.reasoningEffort) ?? 'default');
	let textSelection = $state(null);
	let extractionSelection = $state(null);
	let templateSelection = $state(null);
	let transcriptionSelection = $state(null);
	let textSettings = $derived(textSelection ?? taskTextSettings(saved));
	let extractionSettings = $derived(extractionSelection ?? taskTextSettings(saved, 'extraction'));
	let templateSettings = $derived(templateSelection ?? taskTextSettings(saved, 'template'));
	let transcriptionSettings = $derived(transcriptionSelection ?? form?.transcriptionSettings ?? data.transcriptionSettings);
	let saving = $state(false);
	let mode = $derived(selection ?? form?.settings?.mode ?? data.settings.mode);
	let savingAudio = $state(false);
	let audioSelection = $state(null);
	let limitSelection = $state(null);
	let audio = $derived(form?.gptAudioSettings ?? data.gptAudioSettings);
	let limitSeconds = $derived(limitSelection ?? audio.limitSeconds);
	let substitute = $derived(audioSelection ?? (audio.substitute ? `${audio.substitute.provider}:${audio.substitute.model}` : ''));
</script>

<section class="w-full min-w-0 max-w-3xl space-y-4 break-words">
	<h1 class="page-title">Reporting &amp; transcription settings</h1>
	<p id="mode-help" class="text-sm text-base-content/70">Applies to future processing only. Existing reports are unchanged.</p>
	<p class="text-sm">Choose models independently for each task. <a class="link" href={resolve('/admin/integrations')}>Manage provider API keys</a>. Claude supports text tasks, not audio input. Higher thinking effort can increase time and cost; changing a model resets its effort.</p>
	<div class="min-w-0 space-y-4 rounded-box border border-base-300 bg-base-100 p-4">
	<h2 class="section-title">Report generation</h2>
	<p class="text-sm">Review generated reports before signing.</p>
	{#if data.recoveryWarning}<div class="alert alert-warning" role="alert">{data.recoveryWarning}</div>{/if}
	{#if mode === 'direct_audio' && provider === 'openai' && !data.configured.openai}
		<div class="alert alert-warning" role="alert">OPENAI_API_KEY is missing. Report generation is unavailable.</div>
	{/if}
	{#if mode === 'direct_audio' && provider === 'gemini' && !data.configured.gemini}
		<div class="alert alert-warning" role="alert">GEMINI_API_KEY is missing. Gemini audio models are unavailable.</div>
	{/if}
	{#if form?.error && form.section !== 'gpt_audio'}<div class="alert alert-error" role="alert">{form.error}</div>{/if}
	{#if form?.success && form.section !== 'gpt_audio'}<div class="alert alert-success" role="status">Reporting settings saved.</div>{/if}
	<form method="POST" aria-busy={saving} use:enhance={() => {
		saving = true;
		return async ({ result, update }) => {
			try {
				await update({ reset: false });
				if (result.type === 'success') {
					selection = null;
					modelSelection = null;
					textSelection = null;
					extractionSelection = null;
					templateSelection = null;
					transcriptionSelection = null;
				}
			} finally {
				saving = false;
			}
		};
	}} class="min-w-0 space-y-4">
		<label class="form-control min-w-0" for="reporting-mode">
			<span class="label-text">Reporting mode</span>
		</label>
		<select id="reporting-mode" name="mode" class="select select-bordered w-full min-w-0 max-w-full" value={mode} onchange={(event) => selection = event.currentTarget.value} aria-describedby="mode-help" disabled={saving}>
			{#each REPORT_GENERATION_MODES as entry (entry.id)}
				<option value={entry.id}>{entry.label}</option>
			{/each}
		</select>
		{#if mode === 'direct_audio'}
			<p class="text-sm">Requires FFmpeg. Astra accepts up to 1200 seconds (20 minutes) of total audio, independently of the transcription threshold below. Other audio models use that threshold and their provider's format/size limits. Over-limit audio is never truncated.</p>
			<label class="form-control min-w-0">
				<span class="label-text">Direct audio provider</span>
				<select name="provider" class="select select-bordered w-full min-w-0" value={provider} disabled={saving} onchange={(event) => {
					const next = AUDIO_MODEL_PROVIDERS.find((entry) => entry.id === event.currentTarget.value);
					modelSelection = { provider: next.id, model: next.models[0].id };
				}}>
					{#each AUDIO_MODEL_PROVIDERS as entry (entry.id)}<option value={entry.id}>{entry.label}</option>{/each}
				</select>
			</label>
			<label class="form-control min-w-0">
				<span class="label-text">Direct audio model</span>
				<select name="model" class="select select-bordered w-full min-w-0" value={model} disabled={saving} onchange={(event) => modelSelection = { provider, model: event.currentTarget.value }}>
					{#each models as entry (entry.id)}<option value={entry.id}>{entry.label}</option>{/each}
				</select>
			</label>
			{#if efforts.length}
				<label class="form-control min-w-0">
					<span class="label-text">Direct audio report reasoning effort</span>
					<select name="reasoningEffort" class="select select-bordered w-full min-w-0" value={effort} disabled={saving} aria-describedby="report-reasoning-help" onchange={(event) => modelSelection = { provider, model, reasoningEffort: event.currentTarget.value }}>
						<option value="default">Provider default</option>
						{#each efforts as level (level)}<option value={level}>{level}</option>{/each}
					</select>
				</label>
			{:else}
				<p class="text-sm text-base-content/70">This audio model has no configurable reasoning effort.</p>
			{/if}
		{:else}
			<input type="hidden" name="provider" value={provider} />
			<input type="hidden" name="model" value={model} />
			<input type="hidden" name="reasoningEffort" value={effort} />
		{/if}
		<div id="transcription" class="space-y-3">
			{#if data.transcriptionRecoveryWarning}<div class="alert alert-warning" role="alert">{data.transcriptionRecoveryWarning}</div>{/if}
			<ModelSettingsFields providers={TRANSCRIPTION_PROVIDERS} value={transcriptionSettings} prefix="transcription" label="1. Transcription" configured={data.configured} disabled={saving} onchange={(value) => transcriptionSelection = value} />
			<p class="text-sm text-base-content/70">Used by the transcription pipeline and free-report details extraction. Not used for normal direct audio reporting.</p>
		</div>
		<div hidden={mode === 'direct_audio' && !substitute}>
			<ModelSettingsFields providers={TEXT_MODEL_PROVIDERS} value={textSettings} prefix="reportText" label={mode === 'direct_audio' ? 'Over-limit fallback: report from transcription' : '2. Report from transcription'} configured={data.configured} disabled={saving} onchange={(value) => textSelection = value} />
		</div>
		<p class="text-sm text-base-content/70">The text report model is used after transcription, including over-limit substitution, never for normal direct audio reporting.</p>
		<p id="report-reasoning-help" class="text-sm text-base-content/70">Higher effort can increase processing time and cost; review every report. Changing audio models resets their effort to the provider default.</p>
		<h2 class="section-title">Other AI tasks</h2>
		<p class="text-sm">Independent of reporting mode. Details extraction uses the transcription model above, then the selected text model.</p>
		<ModelSettingsFields providers={TEXT_MODEL_PROVIDERS} value={extractionSettings} prefix="extraction" label="Free report: extract patient and examination details" configured={data.configured} disabled={saving} onchange={(value) => extractionSelection = value} />
		<ModelSettingsFields providers={TEXT_MODEL_PROVIDERS} value={templateSettings} prefix="template" label="Generate normal report templates" configured={data.configured} disabled={saving} onchange={(value) => templateSelection = value} />
		<button class="btn btn-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
	</form>

	</div>

	<div class="min-w-0 space-y-4 rounded-box border border-base-300 bg-base-100 p-4">
	<h2 class="section-title">Audio transcription threshold &amp; fallback</h2>
	<p id="audio-help" class="text-sm">Current threshold: {limitSeconds} seconds. Applies to GPT Audio, GPT Realtime and Gemini transcription and direct reporting. Astra direct reporting instead uses its fixed 1200-second (20-minute) maximum. Dedicated speech-to-text models do not use this threshold.</p>
	<details class="text-sm">
		<summary class="cursor-pointer font-medium">How over-limit processing works</summary>
		<p class="mt-2">Only above the applicable total limit, transcribe the entire recording with the dedicated substitute, then use the selected report-from-transcription model. Only dedicated speech-to-text substitutes are offered to avoid repeating the same audio-model limit. Disabled substitution stops over-limit processing; never truncates audio. Primary transcription selection is unchanged.</p>
	</details>
	{#if data.gptAudioRecoveryWarning}<div class="alert alert-warning" role="alert">{data.gptAudioRecoveryWarning}</div>{/if}
	{#if substitute && !data.configured[textSettings.provider]}
		<div class="alert alert-warning" role="alert">The fallback text report provider's API key is missing. Configure it in Integrations.</div>
	{/if}
	{#if substitute.startsWith('elevenlabs:') && !data.configured.elevenlabs}
		<div class="alert alert-warning" role="alert">ELEVENLABS_API_KEY is missing. The selected substitute is unavailable when the limit is exceeded.</div>
	{/if}
	{#if form?.section === 'gpt_audio' && form.error}<div class="alert alert-error" role="alert">{form.error}</div>{/if}
	{#if form?.section === 'gpt_audio' && form.success}<div class="alert alert-success" role="status">Audio threshold and fallback saved.</div>{/if}
	<form method="POST" aria-busy={savingAudio} use:enhance={() => {
		savingAudio = true;
		return async ({ result, update }) => {
			try {
				await update({ reset: false });
				if (result.type === 'success') {
					audioSelection = null;
					limitSelection = null;
				}
			} finally {
				savingAudio = false;
			}
		};
	}} class="min-w-0 space-y-4">
		<input type="hidden" name="section" value="gpt_audio" />
		<label class="form-control min-w-0" for="gpt-audio-limit">
			<span class="label-text">Audio-model threshold (seconds; does not change Astra's maximum)</span>
		</label>
		<input id="gpt-audio-limit" name="limitSeconds" type="number" min="1" max={MAX_GPT_AUDIO_LIMIT_SECONDS} step="1" required value={limitSeconds} oninput={(event) => limitSelection = event.currentTarget.value} aria-describedby="audio-help" class="input input-bordered w-full" disabled={savingAudio} />
		<label class="form-control min-w-0" for="gpt-audio-substitute">
			<span class="label-text">Over-limit transcription substitute</span>
		</label>
		<select id="gpt-audio-substitute" name="substitute" value={substitute} onchange={(event) => audioSelection = event.currentTarget.value} aria-describedby="audio-help" class="select select-bordered w-full min-w-0 max-w-full" disabled={savingAudio}>
			<option value="">Disabled (stop processing above the limit)</option>
			{#each GPT_AUDIO_SUBSTITUTES as provider (provider.id)}
				<optgroup label={provider.label}>
					{#each provider.models as model (model.id)}
						<option value={`${provider.id}:${model.id}`}>{model.label}</option>
					{/each}
				</optgroup>
			{/each}
		</select>
		<button class="btn btn-primary" type="submit" disabled={savingAudio}>{savingAudio ? 'Saving…' : 'Save audio threshold & fallback'}</button>
	</form>
	</div>
</section>
