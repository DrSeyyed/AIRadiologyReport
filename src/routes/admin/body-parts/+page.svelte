<script>
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	let { data, form } = $props();
	let busy = $state(false);
	let bulkBusy = $state('');
	let reviewing = $state(true);
	const bulk = $derived(reviewing ? form?.bulk : null);
	const selected = $derived(form?.values?.id !== undefined ? form.values : data.selected);
	function enhanceBulk(action) {
		return () => {
			bulkBusy = action;
			return async ({ update }) => {
				try { await update(); reviewing = true; } finally { bulkBusy = ''; }
			};
		};
	}
</script>


<section class="w-full min-w-0 max-w-4xl space-y-4">
	<h1 class="page-title">Manage body parts</h1>
	<p class="text-sm text-base-content/70">Manage the examination and body-part lists used throughout the website.</p>
	{#if form?.error}<div class="alert alert-error" role="alert">{form.error}</div>{/if}
	{#if form?.success}<div class="alert alert-success" role="status">{form.message}</div>{/if}
	<div class="min-w-0 space-y-4 rounded-box border border-base-300 bg-base-100 p-4">
		<h2 class="section-title">{selected ? 'Edit body part' : 'Add body part'}</h2>
		<details class="text-sm">
			<summary class="cursor-pointer font-medium">Naming and template guidance</summary>
			<div class="mt-2 space-y-2">
				<p>Include the contrast type when it distinguishes examinations.</p>
				<p>After adding an entry, create a <a class="link link-primary" href={resolve('/admin/templates')}>report template</a> for each modality you use with it.</p>
			</div>
		</details>
		{#if selected}<p class="text-sm">Changes update labels for existing recordings and templates. Saved report text and signatures are not modified.</p>{/if}
		<form method="POST" action={selected ? '?/update' : '?/create'} use:enhance={() => {
			busy = true;
			return async ({ update }) => {
				try { await update(); } finally { busy = false; }
			};
		}}>
			<fieldset disabled={busy || Boolean(bulkBusy)} class="min-w-0 space-y-3">
				{#if selected}<input type="hidden" name="id" value={selected.id} />{/if}
				<label class="form-control min-w-0">
					<span class="label-text">Code</span>
					<input class="input input-bordered w-full min-w-0" name="code" required maxlength="64" value={form?.values?.code ?? selected?.code ?? ''} placeholder="e.g. WRIST_WO" aria-describedby="body-part-code-help" />
				</label>
				<p id="body-part-code-help" class="text-sm">A unique short code, up to 64 characters. Codes are case-sensitive.</p>
				<label class="form-control min-w-0">
					<span class="label-text">Name</span>
					<input class="input input-bordered w-full min-w-0" name="name" required maxlength="200" value={form?.values?.name ?? selected?.name ?? ''} placeholder="e.g. Wrist without contrast" />
				</label>
				<div class="flex flex-wrap gap-2">
					<button class="btn btn-primary" type="submit">{busy ? 'Saving…' : selected ? 'Save changes' : 'Add body part'}</button>
					{#if selected}<a class="btn btn-outline" href={resolve('/admin/body-parts')}>Cancel / add new</a>{/if}
				</div>
			</fieldset>
		</form>
	</div>
	<div class="min-w-0 space-y-4 rounded-box border border-base-300 bg-base-100 p-4">
		<h2 class="section-title">Add body parts from a list</h2>
		<p class="text-sm">Enter one examination per line, including contrast type when relevant. AI prepares English names and codes. Review the list before confirming; existing entries are shown and will not be added again.</p>
		{#if bulk}
			<p role="status">{bulk.newCount} new body part(s) to add. Nothing is saved until confirmation.</p>
			<div class="min-w-0 overflow-x-auto">
				<table class="table table-sm">
					<caption class="sr-only">Review AI-prepared body parts</caption>
					<thead><tr><th scope="col">Input</th><th scope="col">Code</th><th scope="col">Name</th><th scope="col">Action</th></tr></thead>
					<tbody>{#each bulk.rows as row (row.line)}
						<tr>
							<td class="break-words">{row.source}</td><td class="break-words">{row.code}</td><td class="break-words">{row.name}</td>
							<td>{row.existing_id !== null ? 'Already exists — skip' : row.duplicate_of !== null ? `Repeated line ${row.duplicate_of} — skip` : 'New — add on confirmation'}</td>
						</tr>
					{/each}</tbody>
				</table>
			</div>
			<form method="POST" action="?/confirm" use:enhance={enhanceBulk('confirm')}>
				<input type="hidden" name="bulkText" value={form.bulkText} />
				<input type="hidden" name="proposal" value={JSON.stringify(bulk)} />
				<div class="flex flex-wrap gap-2">
					<button class="btn btn-primary" type="submit" disabled={busy || Boolean(bulkBusy) || !bulk.newCount}>{bulkBusy === 'confirm' ? 'Adding body parts…' : 'Confirm & add new body parts'}</button>
					<button class="btn btn-outline" type="button" disabled={busy || Boolean(bulkBusy)} onclick={() => { reviewing = false; }}>Revise list</button>
				</div>
			</form>
		{:else}
			<form method="POST" action="?/preview" use:enhance={enhanceBulk('preview')}>
				<fieldset class="min-w-0 space-y-3" disabled={busy || Boolean(bulkBusy)}>
					<label class="form-control min-w-0">
						<span class="label-text">Body parts — one per line</span>
						<textarea class="textarea textarea-bordered min-h-40 w-full" name="bulkText" required maxlength="20000" value={form?.bulkText ?? ''} placeholder="Wrist without contrast&#10;Brain with and without contrast&#10;Knee"></textarea>
					</label>
					<p class="text-sm">Up to 100 entries, 200 characters per line. This does not generate report templates.</p>
					<button class="btn btn-primary" type="submit">{bulkBusy === 'preview' ? 'Preparing with AI…' : 'Prepare list with AI'}</button>
					{#if bulkBusy === 'preview'}<p class="text-sm" role="status">Preparing the review list. No body parts are being saved.</p>{/if}
				</fieldset>
			</form>
		{/if}
	</div>
	<div class="min-w-0 space-y-4 rounded-box border border-base-300 bg-base-100 p-4">
	<h2 class="section-title">Existing body parts ({data.bodyParts.length})</h2>
	<div class="min-w-0 overflow-x-auto">
		<table class="table table-sm">
			<thead><tr><th scope="col">Code</th><th scope="col">Name</th><th scope="col">Actions</th></tr></thead>
			<tbody>
				{#each data.bodyParts as row (row.id)}
					<tr>
						<td class="break-words">{row.code}</td>
						<td class="break-words">{row.name}</td>
						<td><a class="btn btn-sm btn-outline" aria-label={`Edit ${row.name}`} href={resolve(`/admin/body-parts?edit=${row.id}`)}>Edit</a></td>
					</tr>
				{:else}<tr><td colspan="3">No body parts yet. Add the first entry above.</td></tr>{/each}
			</tbody>
		</table>
	</div>
	</div>
</section>
