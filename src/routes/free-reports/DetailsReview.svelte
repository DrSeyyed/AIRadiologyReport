<script>
	import { untrack } from 'svelte';
	import SearchableSelect from '$lib/components/SearchableSelect.svelte';
	let { context, modalities, examTypes, onSaved, onClose } = $props();
	let proposal = $state(untrack(() => $state.snapshot(context.proposal)));
	let modality = $state(untrack(() => String(context.proposal.modality_id ?? '')));
	let busy = $state(false);
	let error = $state('');
	let nextKey = 0;
	let examinations = $state(untrack(() => context.proposal.examinations.map((exam) => ({ ...exam, key: nextKey++ }))));

	function move(index, offset) {
		const next = [...examinations];
		[next[index], next[index + offset]] = [next[index + offset], next[index]];
		examinations = next;
	}

	async function save() {
		if (busy) return;
		busy = true;
		error = '';
		try {
			const response = await fetch(`/api/free-reports/${context.studyId}`, {
				method: 'PATCH', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ snapshot: context.snapshot, proposal: {
					...proposal, modality_id: modality ? Number(modality) : null,
					patient_age: proposal.patient_age === '' || proposal.patient_age == null ? null : Number(proposal.patient_age),
					examinations: examinations.map((exam) => ({ exam_type_id: exam.exam_type_id, exam_details: exam.exam_details,
						...(exam.exam_type_id === null ? { code: exam.code, name: exam.name } : {}) }))
				} })
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || 'Unable to save details.');
			await onSaved();
		} catch (caught) { error = caught.message; }
		finally { busy = false; }
	}
</script>

<div class="modal modal-open">
	<div role="dialog" aria-modal="true" aria-labelledby="free-details-title" class="modal-box max-w-4xl space-y-4">
		<h2 id="free-details-title" class="text-xl font-bold">Review free-report details #{context.studyId}</h2>
		<p>Check all dictated details before saving. AI suggestions can be incorrect. Nothing is saved and no body parts are created until confirmation. The first voice date/time and owning attending cannot be changed.</p>
		<p class="text-sm">The selected modality and ordered body parts apply to every recording in this study. Changing examination configuration clears affected unsigned reports.</p>
		<fieldset disabled={busy} class="space-y-4">
			<div class="grid gap-3 md:grid-cols-2">
				<label class="form-control"><span class="label-text">Patient name (required)</span><input class="input input-bordered" dir="auto" bind:value={proposal.patient_fullname} maxlength="200" /></label>
				<label class="form-control"><span class="label-text">Patient code (optional)</span><input class="input input-bordered" bind:value={proposal.patient_code} maxlength="64" /></label>
				<label class="form-control"><span class="label-text">Gender</span><select class="select select-bordered" bind:value={proposal.patient_gender}><option value="unknown">Unknown</option><option value="male">Male</option><option value="female">Female</option></select></label>
				<div class="flex gap-2">
					<label class="form-control min-w-0 flex-1"><span class="label-text">Age (optional)</span><input class="input input-bordered w-full" type="number" min="0" step="1" bind:value={proposal.patient_age} /></label>
					<label class="form-control"><span class="label-text">Age unit</span><select class="select select-bordered" bind:value={proposal.patient_age_unit}><option value="Y">Years</option><option value="M">Months</option><option value="W">Weeks</option><option value="D">Days</option></select></label>
				</div>
				<SearchableSelect label="Modality (required)" options={modalities} bind:value={modality} emptyLabel="Select modality" />
			</div>
			<p class="text-sm">Use English for all metadata. Transliterate patient names into Latin letters. Add only laterality or important reporting instructions to each body part, not findings.</p>
			<div class="flex flex-wrap items-end gap-3">
				<SearchableSelect label="Add existing body part" options={examTypes} emptyLabel="Select body part" resetOnSelect onSelect={(id) => { if (id) examinations = [...examinations, { key: nextKey++, exam_type_id: Number(id), exam_details: '' }]; }} />
				<button class="btn btn-sm btn-outline" onclick={() => examinations = [...examinations, { key: nextKey++, exam_type_id: null, code: '', name: '', exam_details: '' }]}>Add missing body part</button>
			</div>
			<ol class="space-y-3" aria-label="Review body parts">
				{#each examinations as exam, index (exam.key)}
					<li class="rounded-box border p-3 space-y-2">
						<div class="flex flex-wrap gap-2 items-center">
							<span>{index + 1}.</span>
							<label class="form-control min-w-0 flex-1"><span class="label-text">Body part / contrast</span>
								<select class="select select-bordered w-full" value={exam.exam_type_id === null ? 'new' : String(exam.exam_type_id)} onchange={(event) => { exam.exam_type_id = event.currentTarget.value === 'new' ? null : Number(event.currentTarget.value); exam.code ??= ''; exam.name ??= ''; }}>
									<option value="new">New body part (create on confirmation)</option>
									{#each examTypes as option (option.id)}<option value={String(option.id)}>{option.name} ({option.code})</option>{/each}
								</select>
							</label>
							<button class="btn btn-xs" disabled={index === 0} aria-label={`Move body part ${index + 1} up`} onclick={() => move(index, -1)}>Up</button>
							<button class="btn btn-xs" disabled={index === examinations.length - 1} aria-label={`Move body part ${index + 1} down`} onclick={() => move(index, 1)}>Down</button>
							<button class="btn btn-xs btn-outline" onclick={() => examinations = examinations.filter((item) => item.key !== exam.key)}>Remove</button>
						</div>
						{#if exam.exam_type_id === null}
							<div class="grid gap-2 md:grid-cols-2">
								<label class="form-control"><span class="label-text">New code</span><input class="input input-bordered" bind:value={exam.code} maxlength="64" /></label>
								<label class="form-control"><span class="label-text">New name (include contrast)</span><input class="input input-bordered" bind:value={exam.name} maxlength="200" /></label>
							</div>
						{/if}
						<label class="form-control"><span class="label-text">Details / side (English reporting instructions only)</span><input class="input input-bordered" bind:value={exam.exam_details} maxlength="200" /></label>
					</li>
				{/each}
			</ol>
		</fieldset>
		{#if error}<p class="alert alert-error" role="alert">{error}</p>{/if}
		<div class="modal-action"><button class="btn btn-primary" disabled={busy} onclick={save}>{busy ? 'Saving...' : 'Confirm & save details'}</button><button class="btn" disabled={busy} onclick={onClose}>Cancel</button></div>
	</div>
</div>
