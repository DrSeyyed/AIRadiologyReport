<script>
	import { invalidateAll } from '$app/navigation';
	import RecordingsModal from '../studies/RecordingsModal.svelte';
	import StudyTable from '../studies/StudyTable.svelte';
	import EditStudyModal from '../studies/EditStudyModal.svelte';
	import DetailsReview from './DetailsReview.svelte';
	let { data } = $props();
	let recordings = $state(null);
	let review = $state(null);
	let busyId = $state(null);
	let error = $state('');
	let editStudy = $state(null);
	const tableData = $derived({ ...data, studies: data.rows });

	async function details(study) {
		if (busyId) return;
		busyId = study.id;
		error = '';
		try {
			const response = await fetch(`/api/free-reports/${study.id}`, { method: 'POST' });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || 'Unable to load details.');
			review = { studyId: study.id, snapshot: result.snapshot, proposal: result.proposal };
			recordings = null;
		} catch (caught) { error = caught.message; }
		finally { busyId = null; }
	}
</script>

<section class="space-y-4">
	<h1 class="text-2xl font-bold">Free reports</h1>
	<p>Standalone attending reports. Send a voice privately to the existing Telegram bot to start a study. Reply to that voice to append audio, or reply with <code>/delete</code> to remove it. Only the owning attending and administrators can access the study.</p>
	<p class="text-sm">Dates use the first voice's send time in Tehran, not the extraction time. Extract English details, confirm, then use Edit study or Recordings &amp; reports. Body-part details contain laterality and important reporting instructions. The owner or administrator can confirm printing after the attending signs. Normal AI provider charges apply.</p>
	{#if busyId}<p role="status">Working on free report #{busyId}. AI extraction can take several minutes...</p>{/if}
	{#if error}<p class="alert alert-error" role="alert">{error}</p>{/if}
	<StudyTable data={tableData} freeReports onExtract={details} extractingId={busyId} bind:showEditModal={editStudy} bind:recordingsForStudy={recordings} />
</section>
{#if recordings}<RecordingsModal study={recordings} {data} onClose={() => recordings = null} onEditStudy={(study) => { recordings = null; editStudy = study; }} />{/if}
{#if editStudy}{#key editStudy.id}<EditStudyModal {data} study={editStudy} onClose={() => editStudy = null} onSaved={async () => { await invalidateAll(); editStudy = null; }} />{/key}{/if}
{#if review}{#key review}<DetailsReview context={review} modalities={data.modalities} examTypes={data.exam_types} onClose={() => review = null} onSaved={async () => { await invalidateAll(); review = null; }} />{/key}{/if}
