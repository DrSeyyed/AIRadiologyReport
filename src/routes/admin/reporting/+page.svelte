<script>
	import { enhance } from '$app/forms';
	import { REPORT_GENERATION_MODES } from '$lib/report-generation-models.js';
	import { AUDIO_MODEL_PROVIDERS } from '$lib/audio-models.js';
	import { reasoningEfforts, TEXT_REPORT_MODEL } from '$lib/reasoning-effort.js';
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
	let textEffortSelection = $state(null);
	let textEffort = $derived(textEffortSelection ?? saved.textReasoningEffort ?? 'default');
	const textEfforts = reasoningEfforts({ provider: 'openai', model: TEXT_REPORT_MODEL });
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
	<h1 class="page-title">Reporting settings</h1>
	<p id="mode-help" class="text-sm text-base-content/70">Applies to future processing only. Existing reports are unchanged.</p>
	<div class="min-w-0 space-y-4 rounded-box border border-base-300 bg-base-100 p-4">
	<h2 class="section-title">Report generation</h2>
	<p class="text-sm">Review generated reports before signing.</p>
	{#if data.recoveryWarning}<div class="alert alert-warning" role="alert">{data.recoveryWarning}</div>{/if}
	{#if (mode !== 'direct_audio' || provider === 'openai') && !data.configured.openai}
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
					textEffortSelection = null;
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
			<p class="text-sm">Requires FFmpeg. Uses the shared audio-model total recording limit below.</p>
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
		<label class="form-control min-w-0">
			<span class="label-text">Text report reasoning effort ({TEXT_REPORT_MODEL})</span>
			<select name="textReasoningEffort" class="select select-bordered w-full min-w-0" value={textEffort} disabled={saving} aria-describedby="text-reasoning-help report-reasoning-help" onchange={(event) => textEffortSelection = event.currentTarget.value}>
				<option value="default">Provider default</option>
				{#each textEfforts as level (level)}<option value={level}>{level}</option>{/each}
			</select>
		</label>
		<p id="text-reasoning-help" class="text-sm text-base-content/70">Used after transcription, including over-limit substitution. Independent of direct audio reasoning.</p>
		<p id="report-reasoning-help" class="text-sm text-base-content/70">Higher effort can increase processing time and cost; review every report. Changing audio models resets their effort to the provider default.</p>
		<button class="btn btn-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
	</form>

	</div>

	<div class="min-w-0 space-y-4 rounded-box border border-base-300 bg-base-100 p-4">
	<h2 class="section-title">Audio-model duration policy</h2>
	<p id="audio-help" class="text-sm">Shared by GPT Audio, GPT 6.3 Astra, GPT Realtime and Gemini in both workflows. Astra uses the lower of this limit and 1200 seconds (20 minutes).</p>
	<details class="text-sm">
		<summary class="cursor-pointer font-medium">How over-limit processing works</summary>
		<p class="mt-2">Only above the total limit, substitute the entire recording, then generate with gpt-6.1-sol. Disabled substitution stops over-limit processing; never truncates audio. Primary transcription selection is unchanged.</p>
	</details>
	{#if data.gptAudioRecoveryWarning}<div class="alert alert-warning" role="alert">{data.gptAudioRecoveryWarning}</div>{/if}
	{#if substitute && !data.configured.openai}
		<div class="alert alert-warning" role="alert">OPENAI_API_KEY is missing. Over-limit substitution requires OpenAI report generation.</div>
	{/if}
	{#if substitute.startsWith('elevenlabs:') && !data.configured.elevenlabs}
		<div class="alert alert-warning" role="alert">ELEVENLABS_API_KEY is missing. The selected substitute is unavailable when the limit is exceeded.</div>
	{/if}
	{#if form?.section === 'gpt_audio' && form.error}<div class="alert alert-error" role="alert">{form.error}</div>{/if}
	{#if form?.section === 'gpt_audio' && form.success}<div class="alert alert-success" role="status">GPT Audio settings saved.</div>{/if}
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
			<span class="label-text">Total recording limit (seconds)</span>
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
		<button class="btn btn-primary" type="submit" disabled={savingAudio}>{savingAudio ? 'Saving…' : 'Save GPT Audio settings'}</button>
	</form>
	</div>
</section>
