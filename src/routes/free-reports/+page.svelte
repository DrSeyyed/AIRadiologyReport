<script>
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import RecordingsModal from '../studies/RecordingsModal.svelte';
	import DetailsReview from './DetailsReview.svelte';
	let { data } = $props();
	let recordings = $state(null);
	let review = $state(null);
	let busyId = $state(null);
	let error = $state('');

	async function details(study, extract = false) {
		if (busyId) return;
		busyId = study.id;
		error = '';
		try {
			const response = await fetch(`/api/free-reports/${study.id}`, { method: extract ? 'POST' : 'GET' });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || 'Unable to load details.');
			const current = result.study;
			const recording = current?.recordings?.[0];
			review = { studyId: study.id, snapshot: result.snapshot, proposal: result.proposal ?? {
				patient_fullname: current.patient_fullname === 'Unidentified (review voice)' ? '' : current.patient_fullname,
				patient_code: current.patient_code.startsWith('FREE-') ? '' : current.patient_code,
				patient_gender: current.patient_gender, patient_age: current.patient_age, patient_age_unit: current.patient_age_unit,
				description: current.description || '', modality_id: recording?.modality_id ?? current.modality_id,
				examinations: (recording?.exam_types || []).map((exam) => ({ exam_type_id: exam.id, exam_details: exam.exam_details || '' }))
			} };
			recordings = null;
		} catch (caught) { error = caught.message; }
		finally { busyId = null; }
	}
</script>

<section class="space-y-4">
	<h1 class="text-2xl font-bold">Free reports</h1>
	<p>Standalone attending reports. Send a voice privately to the existing Telegram bot to start a study. Reply to that voice to append audio, or reply with <code>/delete</code> to remove it. Only the owning attending and administrators can access the study.</p>
	<p class="text-sm">Dates use the first voice's send time in Tehran, not the extraction time. Extract details, review and confirm, then open Recordings &amp; reports. Only the attending signature is required. Normal AI provider charges apply.</p>
	<button class="btn btn-sm btn-outline" disabled={busyId !== null} onclick={() => invalidateAll()}>Refresh</button>
	{#if busyId}<p role="status">Working on free report #{busyId}. AI extraction can take several minutes...</p>{/if}
	{#if error}<p class="alert alert-error" role="alert">{error}</p>{/if}
	<div class="overflow-x-auto rounded-box border">
		<table class="table">
			<thead><tr><th>Patient</th><th>First voice (Jalali / Tehran)</th>{#if data.user.role === 'admin'}<th>Attending</th>{/if}<th>Examination</th><th>Status</th><th>Actions</th></tr></thead>
			<tbody>
				{#each data.rows as study (study.id)}
					<tr>
						<td><strong dir="auto">{study.patient_fullname}</strong><br />{study.patient_code}<br /><span class="text-xs">#{study.id}</span></td>
						<td class="whitespace-nowrap">{study.exam_date_jalali}<br />{study.exam_time}</td>
						{#if data.user.role === 'admin'}<td>{study.attending_fullname || 'Owner unavailable'}</td>{/if}
						<td>{study.modality_code || 'Not configured'}<br />{study.examinations || ''}</td>
						<td>{#if study.disabled}Disabled{:else if study.pending_count}{study.pending_count} audio pending{:else if study.recording_count && study.signed_count === study.recording_count}Signed{:else if study.report_count}{study.report_count} reports / {study.signed_count} signed{:else}{study.recording_count} recordings{/if}</td>
						<td><div class="flex flex-wrap gap-2">
							<button class="btn btn-sm btn-primary" disabled={busyId !== null || study.disabled || study.pending_count > 0 || !study.recording_count || study.signed_count > 0} onclick={() => details(study, true)}>Extract details with AI</button>
							<button class="btn btn-sm btn-outline" disabled={busyId !== null || study.disabled || study.pending_count > 0 || !study.recording_count || study.signed_count > 0} onclick={() => details(study)}>Review details</button>
							<button class="btn btn-sm" disabled={busyId !== null} onclick={() => recordings = study}>Recordings &amp; reports</button>
						</div></td>
					</tr>
				{:else}<tr><td colspan={data.user.role === 'admin' ? 6 : 5}>No free reports yet. Send the bot a private voice to begin.</td></tr>{/each}
			</tbody>
		</table>
	</div>
	<div class="flex flex-wrap items-center gap-3">
		{#if data.page > 1}<a class="btn btn-sm" href={resolve(`/free-reports?page=${data.page - 1}`)}>Previous</a>{/if}
		<span>Page {data.page} of {data.totalPages} ({data.total} studies)</span>
		{#if data.page < data.totalPages}<a class="btn btn-sm" href={resolve(`/free-reports?page=${data.page + 1}`)}>Next</a>{/if}
	</div>
</section>
{#if recordings}<RecordingsModal study={recordings} {data} onClose={() => recordings = null} onEditStudy={(study) => details(study)} />{/if}
{#if review}{#key review}<DetailsReview context={review} modalities={data.modalities} examTypes={data.exam_types} onClose={() => review = null} onSaved={async () => { await invalidateAll(); review = null; }} />{/key}{/if}
