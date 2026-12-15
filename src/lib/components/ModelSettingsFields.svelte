<script>
	import { reasoningEfforts } from '$lib/reasoning-effort.js';
	let { providers, value, prefix, label, configured, disabled = false, onchange } = $props();
	let models = $derived(providers.find((entry) => entry.id === value.provider).models);
	let efforts = $derived(reasoningEfforts(value));
</script>

<fieldset class="min-w-0 space-y-3 rounded-box border border-base-300 p-4" {disabled}>
	<legend class="font-semibold">{label}</legend>
	<label class="form-control min-w-0">
		<span class="label-text">Provider</span>
		<select name={`${prefix}Provider`} class="select select-bordered w-full min-w-0" value={value.provider} onchange={(event) => {
			const provider = providers.find((entry) => entry.id === event.currentTarget.value);
			onchange({ provider: provider.id, model: provider.models[0].id });
		}}>
			{#each providers as provider (provider.id)}<option value={provider.id}>{provider.label}</option>{/each}
		</select>
	</label>
	<label class="form-control min-w-0">
		<span class="label-text">Model</span>
		<select name={`${prefix}Model`} class="select select-bordered w-full min-w-0" value={value.model} onchange={(event) => onchange({ provider: value.provider, model: event.currentTarget.value })}>
			{#each models as model (model.id)}<option value={model.id}>{model.label}</option>{/each}
		</select>
	</label>
	{#if efforts.length}
		<label class="form-control min-w-0">
			<span class="label-text">Thinking effort</span>
			<select name={`${prefix}ReasoningEffort`} class="select select-bordered w-full min-w-0" value={value.reasoningEffort ?? 'default'} onchange={(event) => onchange({ ...value, reasoningEffort: event.currentTarget.value })}>
				<option value="default">Provider default</option>
				{#each efforts as effort (effort)}<option value={effort}>{effort}</option>{/each}
			</select>
		</label>
	{:else}
		<p class="text-sm text-base-content/70">This model has no configurable thinking effort.</p>
	{/if}
	{#if !configured[value.provider]}
		<p role="alert" class="text-sm text-warning">The selected provider's API key is missing. Configure it in Integrations before processing.</p>
	{/if}
</fieldset>
