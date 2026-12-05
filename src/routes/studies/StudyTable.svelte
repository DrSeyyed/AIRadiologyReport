<script>
	import { onMount } from 'svelte';
	import Filters from './Filters.svelte';
	import StudyPagination from './StudyPagination.svelte';
	import { patientName } from '$lib/patient-name.js';
	import StudyAttention from './StudyAttention.svelte';
	import StudyDescription from './StudyDescription.svelte';
	import PacsViewer from './PacsViewer.svelte';
	import DeleteStudyModal from './DeleteStudyModal.svelte';
	import StudyFavorite from './StudyFavorite.svelte';
	import FavoriteStudyModal from './FavoriteStudyModal.svelte';
	import { canImportStudies, canRestoreStudy } from '$lib/study-permissions.js';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { studySortHref } from '$lib/study-sorting.js';
	import { studyRowStatus, studyRowStatuses, studyStatusHref } from '$lib/study-row-status.js';
	import { floatingDisclosure } from '$lib/floating-disclosure.js';

	let { data, showNewModal = $bindable(), showEditModal = $bindable(), recordingsForStudy = $bindable(), freeReports = false, onExtract, extractingId = null } = $props();
	let warning = $state('');
	let notice = $state('');
	let restoringId = $state(null);
	let refreshingTelegramId = $state(null);
	let deleteForStudy = $state(null);
	let favoriteForStudy = $state(null);
	let tableScroll = $state();
	let tableElement = $state();
	let tableOverflows = $state(false);
	let canScrollLeft = $state(false);
	let canScrollRight = $state(false);

	function updateTableScroll() {
		if (!tableScroll) return;
		const maximum = tableScroll.scrollWidth - tableScroll.clientWidth;
		tableOverflows = maximum > 1;
		canScrollLeft = tableScroll.scrollLeft > 1;
		canScrollRight = tableScroll.scrollLeft < maximum - 1;
	}

	function scrollTable(direction) {
		tableScroll?.scrollBy({ left: direction * tableScroll.clientWidth * 0.75, behavior: 'smooth' });
	}

	onMount(() => {
		const observer = new ResizeObserver(updateTableScroll);
		observer.observe(tableScroll);
		observer.observe(tableElement);
		updateTableScroll();
		return () => observer.disconnect();
	});
	const isAdmin = $derived(data.user?.role === 'admin');
	const readOnly = $derived(data.user?.role === 'typist');
	const base = $derived(freeReports ? '/free-reports' : '/studies');
	const statuses = $derived(studyRowStatuses.map((status) => freeReports && status.key === 'signed' ? { ...status, label: 'All signed (A/T)' } : status));
	const headers = $derived([
		{ label: 'Patient', columns: [{ key: 's.patient_code', label: 'Code' }, { key: 's.patient_fullname', label: 'Full name' }, { key: 's.patient_age', label: 'Age' }] },
		{ label: 'Examination', columns: [{ key: 's.exam_date_jalali', label: freeReports ? 'First voice / Tehran' : 'Date / time' }, { key: 'source_modality', label: freeReports ? 'Modality' : 'Source modality' }, { key: 'source_description', label: freeReports ? 'Body parts / details' : 'Source description' }] },
		{ label: 'Review team', columns: [{ key: 'attending_fullname', label: 'Study attending' }, ...freeReports ? [] : [{ key: 'residents', label: 'Resident' }]] },
		{ label: 'Reporting', columns: [{ key: 'recording_count', label: 'Recordings' }, { key: 'report_count', label: 'Reports' }, ...freeReports ? [] : [{ key: 'resident_checked_count', label: 'R', name: 'Resident signatures' }], { key: 'attending_checked_count', label: 'A', name: 'Attending signatures' }, { key: 'typist_checked_count', label: 'T', name: 'Typist signatures' }] },
		{ label: 'Status', columns: [] },
		{ label: 'Actions', columns: freeReports ? [] : [{ key: 'is_favorite', label: 'My favorites' }] }
	]);
	const signatureRoles = $derived([
		...freeReports ? [] : [{ key: 'resident_checked_count', label: 'Resident', short: 'R' }],
		{ key: 'attending_checked_count', label: 'Attending', short: 'A' },
		{ key: 'typist_checked_count', label: 'Typist', short: 'T' }
	]);

	function canDelete(study) {
		if (freeReports) return !study.attending_checked_count && !study.typist_checked_count;
		return isAdmin || !study.attending_checked_count || (data.user?.role === 'attending' && data.user.id === study.corresponding_attending_id);
	}

	async function restore(study) {
		if (restoringId !== null) return;
		restoringId = study.id;
		warning = '';
		notice = '';
		try {
			const response = await fetch(`/api/studies/${study.id}/restore`, { method: 'POST' });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || 'Restore failed');
			warning = result.notification_warning || '';
			notice = 'Study restored. Existing recordings and reports were kept.';
			await invalidateAll();
		} catch (error) { warning = error.message || 'Restore failed'; }
		finally { restoringId = null; }
	}

	async function refreshTelegram(study) {
		if (refreshingTelegramId !== null) return;
		refreshingTelegramId = study.id;
		warning = '';
		notice = '';
		try {
			const response = await fetch(resolve(`/api/studies/${study.id}/telegram-refresh`), { method: 'POST' });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || 'Unable to queue Telegram refresh.');
			notice = result.already_running ? 'Telegram refresh is already queued for this study.'
				: 'Telegram refresh queued. The message will be updated or recreated with the current study status. Track progress in Admin → Study message refresh.';
		} catch (error) { warning = error.message || 'Unable to queue Telegram refresh.'; }
		finally { refreshingTelegramId = null; }
	}

	async function deleted(result) {
		notice = '';
		deleteForStudy = null;
		warning = result.notification_warning || '';
		await invalidateAll();
	}
</script>

{#if favoriteForStudy}
	{#key favoriteForStudy.id}
		<FavoriteStudyModal study={favoriteForStudy} categories={data.favorites.categories} onClose={() => (favoriteForStudy = null)} onSaved={async () => { favoriteForStudy = null; await invalidateAll(); }} />
	{/key}
{/if}
{#if notice}<div class="alert alert-success" role="status">{notice}</div>{/if}
{#if warning}<div class="alert alert-warning" role="status">{warning}</div>{/if}
{#if deleteForStudy}<DeleteStudyModal study={deleteForStudy} onClose={() => (deleteForStudy = null)} onDeleted={deleted} />{/if}
<section class="study-workspace" aria-label="Study worklist">
	<header class="worklist-toolbar">
		<div>
			<p class="eyebrow">Clinical workspace</p>
			<h2 class="page-title">{freeReports ? 'Free reports' : 'Studies'} <span class="result-count">{data.paging.total ?? data.studies.length}</span></h2>
			<p class="toolbar-caption">Patient, examination and reporting progress at a glance.</p>
		</div>
		<div class="toolbar-actions">
			{#if freeReports}
				<button class="btn btn-sm btn-outline" disabled={extractingId !== null} onclick={() => invalidateAll()}>Refresh</button>
			{:else}
			{#if canImportStudies(data.user)}<a class="btn btn-sm btn-outline" href={resolve('/studies/import')}>Import studies</a>{/if}
			{#if !readOnly}<button class="btn btn-sm btn-primary" onclick={() => (showNewModal = true)}>+ New Study</button>{/if}
			{/if}
		</div>
	</header>
	<nav class="status-navigation" aria-label="Study status filters">
		<ul>
			{#each [{ key: '', label: 'All studies' }, ...statuses] as status (status.key)}
				<li>
					<a class="study-status status-filter" data-study-status={status.key}
						aria-current={(data.filters.status || '') === status.key ? 'true' : undefined}
						href={resolve(studyStatusHref(page.url.search, status.key, base))}>
						<span class="status-dot" aria-hidden="true"></span>{status.label}
					</a>
				</li>
			{/each}
		</ul>
	</nav>
	{#if !freeReports}<Filters {data} />{/if}
	{#if tableOverflows}
		<div class="table-scroll-controls">
			<p>Scroll horizontally to see all columns</p>
			<div class="scroll-buttons">
				<button type="button" class="btn btn-xs btn-square" aria-label="Scroll table left" aria-controls="study-worklist-table" disabled={!canScrollLeft} onclick={() => scrollTable(-1)}><span aria-hidden="true">←</span></button>
				<button type="button" class="btn btn-xs btn-square" aria-label="Scroll table right" aria-controls="study-worklist-table" disabled={!canScrollRight} onclick={() => scrollTable(1)}><span aria-hidden="true">→</span></button>
			</div>
		</div>
	{/if}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to focus this region to scroll the table.) -->
	<div id="study-worklist-table" bind:this={tableScroll} class="study-table-scroll w-full min-w-0 max-w-full overflow-x-auto" role="region" aria-label="Studies table, scroll horizontally" tabindex="0" onscroll={updateTableScroll}>
		<table bind:this={tableElement} class="study-table">
			<caption class="sr-only">Study worklist grouped by patient, examination, review team, reporting, status and actions.</caption>
			<colgroup><col class="patient-column" /><col class="examination-column" /><col class="team-column" /><col class="reporting-column" /><col class="status-column" /><col class="actions-column" /></colgroup>
			<thead>
				<tr>
					{#each headers as header (header.label)}
						{@const activeColumn = header.columns.find((column) => column.key === data.paging.orderedby)}
						<th scope="col" aria-sort={activeColumn ? data.paging.orderdir === 'ASC' ? 'ascending' : 'descending' : 'none'}>
							<div class="column-title">{header.label}</div>
							{#if header.columns.length}
							<details class="column-sort" use:floatingDisclosure>
								<summary aria-label={`Sort ${header.label.toLowerCase()}`}>{activeColumn ? `${activeColumn.label} ${data.paging.orderdir === 'ASC' ? '↑' : '↓'}` : 'Sort'}</summary>
								<div class="sort-options floating-panel" data-floating-panel>
									{#each header.columns as column (column.key)}
										{@const active = data.paging.orderedby === column.key}
										{@const nextDirection = active && data.paging.orderdir === 'ASC' ? 'descending' : 'ascending'}
										<a class="sort-link" class:sort-active={active}
											href={resolve(studySortHref(page.url.search, column.key, data.paging.orderedby, data.paging.orderdir, base))}
											aria-label={`Sort by ${column.name || column.label}, ${nextDirection}`}>
											{column.name || column.label} <span aria-hidden="true">{active ? data.paging.orderdir === 'ASC' ? '↑' : '↓' : '↕'}</span>
										</a>
									{/each}
								</div>
							</details>
							{/if}
						</th>
					{/each}
				</tr>
			</thead>
			<tbody>
				{#each data.studies as study (study.id)}
					{@const status = studyRowStatus(study)}
					{@const recordingCount = study.recording_count ?? 0}
					<tr class="study-status" data-study-status={status}>
						<td>
							<div class="patient-name" class:line-through={Boolean(study.disabled)} dir="auto">{patientName(study)}</div>
							<div class="patient-meta"><span class="field-label">ID</span> <span class="patient-code" dir="auto">{study.patient_code}</span></div>
							<div class="secondary-text">Age {study.patient_age == null ? '—' : `${study.patient_age} ${study.patient_age_unit ?? 'Y'}`}</div>
						</td>
						<td>
							<div class="exam-heading"><span class="modality-badge" dir="auto">{study.source_modality || study.modality_code || '—'}</span><span class="exam-date">{study.exam_date_jalali}<span class="exam-time">{study.exam_time}</span></span></div>
							<div class="exam-description"><StudyDescription text={freeReports ? study.source_description || 'Not configured' : study.source_description || study.description || '-'} /></div>
						</td>
						<td>
							<div class="reviewer"><span class="field-label">Attending</span><span dir="auto">{study.attending_fullname || 'Unassigned'}</span></div>
							{#if !freeReports}<div class="reviewer"><span class="field-label">Resident</span><div>{#each study.residents as resident (resident.id)}<div dir="auto">{resident.full_name}</div>{:else}<span class="secondary-text">Unassigned</span>{/each}</div></div>{/if}
							<details class="attention-disclosure" use:floatingDisclosure>
								<summary class:attention-active={Boolean(study.needs_attention)}>{study.needs_attention ? 'Needs attention' : study.attention_note ? 'Attention note' : readOnly || study.disabled ? 'Attention' : 'Add attention note'}</summary>
								<div class="attention-editor floating-panel" data-floating-panel><StudyAttention {study} user={data.user} /></div>
							</details>
							{#if study.attention_note}<p class="attention-preview" dir="auto">{study.attention_note}</p>{/if}
						</td>
						<td>
							<div class="report-metrics" aria-label="Recording and report counts">
								<div><strong>{recordingCount}</strong><span>Recordings</span></div>
								<div><strong>{study.report_count ?? 0}</strong><span>Reports</span></div>
							</div>
							<div class="signature-list" title="Signatures: signed / recordings">
								{#each signatureRoles as role (role.key)}
									{@const checked = study[role.key] ?? 0}
									<span class="signature-chip" class:signature-complete={recordingCount > 0 && checked === recordingCount} aria-label={`${role.label} signatures: ${checked} of ${recordingCount}`} title={`${role.label} signatures`}><span>{role.short}</span> {checked}/{recordingCount}</span>
								{/each}
							</div>
						</td>
						<td>
							<span class="status-badge" class:disabled-badge={Boolean(study.disabled)}>{statuses.find((item) => item.key === status)?.label}</span>
							{#if freeReports && study.pending_count}<p class="secondary-text">{study.pending_count} audio pending</p>{/if}
						</td>
						<td>
							<div class="row-actions">
								<button class="btn btn-xs btn-primary report-button" onclick={() => { recordingsForStudy = study; }}>Recordings & reports <span aria-hidden="true">→</span></button>
								{#if freeReports}
									<button class="btn btn-xs btn-outline report-button" disabled={extractingId !== null || study.disabled || study.pending_count > 0 || !recordingCount || !canDelete(study)} onclick={() => onExtract(study)}>Extract details with AI</button>
								{:else}<div class="quick-actions"><PacsViewer {study} template={data.pacsViewerUrl} user={data.user} /><StudyFavorite {study} compact /></div>{/if}
								<details class="more-actions" use:floatingDisclosure>
									<summary class="btn btn-xs btn-ghost" aria-label={`More actions for study ${study.patient_code}`}>More actions</summary>
									<div class="action-list floating-panel" data-floating-panel>
										{#if !freeReports}<button class="btn btn-xs btn-ghost action-button" onclick={() => (favoriteForStudy = study)}>Favorite categories{study.favorite_category_ids?.length ? ` (${study.favorite_category_ids.length})` : ''}</button>{/if}
										{#if isAdmin && !freeReports}
											<button class="btn btn-xs btn-ghost action-button" disabled={refreshingTelegramId !== null} onclick={() => refreshTelegram(study)}>{refreshingTelegramId === study.id ? 'Queuing Telegram refresh…' : 'Refresh Telegram message'}</button>
										{/if}
										{#if !readOnly}
											{#if !freeReports && study.disabled && canRestoreStudy(data.user)}
												<button class="btn btn-xs btn-primary action-button" disabled={restoringId !== null} onclick={() => restore(study)}>{restoringId === study.id ? 'Restoring…' : 'Restore study'}</button>
											{/if}
											<button class="btn btn-xs btn-ghost action-button" disabled={Boolean(study.disabled) || (freeReports && (extractingId !== null || study.pending_count > 0 || !canDelete(study)))} onclick={() => (showEditModal = study)}>Edit study</button>
											<button class="btn btn-xs btn-error action-button" disabled={!canDelete(study)} onclick={() => { warning = ''; deleteForStudy = study; }}>{study.disabled ? 'Retry deletion' : 'Delete'}</button>
										{/if}
									</div>
								</details>
							</div>
						</td>
					</tr>
				{:else}<tr><td colspan="6" class="empty-state"><strong>{freeReports ? 'No free reports yet' : 'No studies found'}</strong><span>{freeReports ? 'Send the bot a private voice, or choose another status.' : 'Try a different search, date range or status.'}</span></td></tr>{/each}
			</tbody>
		</table>
	</div>
	<StudyPagination paging={data.paging} position="below table" {base} />
</section>

<style>
	.study-workspace {
		--worklist-min-width: 60rem;
		width: 100%;
		min-width: 0;
		max-width: 96rem;
		overflow: hidden;
		border: 1px solid var(--app-border);
		border-radius: 1rem;
		background: var(--app-surface);
		color: var(--app-text-strong);
		box-shadow: 0 4px 18px rgb(15 23 42 / 4%);
	}

	.worklist-toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		padding: 1.5rem;
	}

	.eyebrow,
	.field-label {
		font-size: 0.6875rem;
		font-weight: 600;
		color: var(--app-text-muted);
	}

	.eyebrow {
		text-transform: uppercase;
		letter-spacing: 0.12em;
		margin-bottom: 0.25rem;
	}

	h2 {
		display: flex;
		align-items: center;
		gap: 0.625rem;
	}

	.result-count {
		padding: 0.125rem 0.5rem;
		border-radius: 0.5rem;
		background: var(--app-surface-subtle);
		color: var(--app-text-secondary);
		font-size: 0.8125rem;
		letter-spacing: normal;
	}

	.toolbar-caption,
	.secondary-text {
		font-size: 0.75rem;
		color: var(--app-text-muted);
	}

	.toolbar-caption { margin-top: 0.25rem; }
	.toolbar-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }

	summary { cursor: pointer; }
	summary:focus-visible,
	a:focus-visible,
	button:focus-visible,
	.study-table-scroll:focus-visible { outline: 2px solid var(--app-focus-strong); outline-offset: -2px; }

	.status-navigation { border-top: 1px solid var(--app-border); padding: 0.75rem 1.5rem; }
	.status-navigation ul { display: flex; flex-wrap: wrap; gap: 0.375rem; }
	.study-status { --status-ink: #475569; --status-tint: #f1f5f9; --status-dot: #94a3b8; }
	.study-status[data-study-status='attention'] { --status-ink: #854d0e; --status-tint: #fef9c3; --status-dot: #eab308; }
	.study-status[data-study-status='no-recording'] { --status-ink: #991b1b; --status-tint: #fef2f2; --status-dot: #ef4444; }
	.study-status[data-study-status='unsigned'] { --status-ink: #9d174d; --status-tint: #fdf2f8; --status-dot: #ec4899; }
	.study-status[data-study-status='signed'] { --status-ink: #166534; --status-tint: #f0fdf4; --status-dot: #22c55e; }
	.study-status[data-study-status='disabled'] { --status-ink: #4b5563; --status-tint: #f3f4f6; --status-dot: #9ca3af; }
	:global([data-theme='dark']) .study-status { --status-ink: #cbd5e1; --status-tint: #1e293b; }
	:global([data-theme='dark']) .study-status[data-study-status='attention'] { --status-ink: #fde68a; --status-tint: #422006; }
	:global([data-theme='dark']) .study-status[data-study-status='no-recording'] { --status-ink: #fecaca; --status-tint: #450a0a; }
	:global([data-theme='dark']) .study-status[data-study-status='unsigned'] { --status-ink: #fbcfe8; --status-tint: #500724; }
	:global([data-theme='dark']) .study-status[data-study-status='signed'] { --status-ink: #bbf7d0; --status-tint: #052e16; }
	:global([data-theme='dark']) .study-status[data-study-status='disabled'] { --status-ink: #d1d5db; --status-tint: #1f2937; }
	.status-filter { display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2rem; padding: 0.375rem 0.625rem; border-radius: 0.5rem; font-size: 0.75rem; color: var(--app-text-muted); }
	.status-filter:hover { background: var(--app-surface-muted); }
	.status-filter[aria-current='true'] { background: var(--status-tint); color: var(--status-ink); font-weight: 700; box-shadow: inset 0 0 0 1px var(--status-dot); }
	.status-dot { width: 0.375rem; height: 0.375rem; flex-shrink: 0; border-radius: 50%; background: var(--status-dot); }

	.table-scroll-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.5rem 1rem; border-top: 1px solid var(--app-border); background: var(--app-surface-muted); color: var(--app-text-muted); font-size: 0.75rem; }
	.scroll-buttons { display: flex; gap: 0.375rem; }
	.scroll-buttons button { width: 2rem; height: 2rem; min-height: 2rem; border-radius: 0.375rem; }
	.study-table-scroll { border-top: 1px solid var(--app-border); }
	.study-table { width: 100%; min-width: calc(var(--worklist-min-width) - 2px); table-layout: fixed; border-collapse: collapse; text-align: left; font-size: 0.8125rem; }
	.patient-column { width: 20%; }
	.examination-column { width: 16%; }
	.team-column { width: 17%; }
	.reporting-column { width: 17%; }
	.status-column { width: 10%; }
	.actions-column { width: 20%; }
	.study-table th { vertical-align: top; padding: 0.625rem 0.875rem; background: var(--app-surface-muted); border-bottom: 1px solid var(--app-border); font-weight: 500; }
	.study-table td { vertical-align: top; padding: 0.75rem 0.875rem; border-bottom: 1px solid var(--app-border-soft); white-space: normal; overflow-wrap: anywhere; }
	.study-table td > * { min-width: 0; max-width: 100%; }
	.study-table tbody tr:last-child td { border-bottom: 0; }
	.study-table tbody tr:hover { background: var(--app-row-hover); }
	.study-table tbody tr[data-study-status='disabled'] { background: var(--app-surface-muted); }
	.study-table tbody td:first-child { border-left: 3px solid var(--status-dot); }
	.column-title { font-size: 0.75rem; font-weight: 700; color: var(--app-text-secondary); }
	.column-sort { margin-top: 0.125rem; font-size: 0.6875rem; color: var(--app-text-muted); }
	.column-sort > summary { width: fit-content; }
	.floating-panel { position: fixed; z-index: 35; border: 1px solid var(--app-border); border-radius: 0.5rem; background: var(--app-surface); box-shadow: 0 10px 30px rgb(15 23 42 / 14%); }
	.sort-options { display: grid; gap: 0.25rem; min-width: 11rem; padding: 0.375rem; }
	.sort-link { display: flex; justify-content: space-between; gap: 0.375rem; padding: 0.25rem; color: var(--app-text-secondary); }
	.sort-link:hover,
	.sort-active { color: var(--app-accent-ink); text-decoration: underline; }

	.patient-name { font-size: 0.8125rem; line-height: 1.5; font-weight: 600; }
	.patient-meta { display: flex; align-items: baseline; gap: 0.375rem; margin: 0.25rem 0 0.125rem; }
	.patient-code { min-width: 0; font-family: ui-monospace, monospace; font-size: 0.75rem; color: var(--app-text-secondary); }
	.status-badge { display: inline-block; max-width: 100%; padding: 0.25rem 0.5rem; border-radius: 0.375rem; background: var(--status-tint); color: var(--status-ink); font-size: 0.6875rem; font-weight: 600; }
	.disabled-badge { width: max-content; white-space: nowrap; overflow-wrap: normal; flex-shrink: 0; }
	.exam-heading { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 0.625rem; }
	.modality-badge { max-width: 100%; padding: 0.25rem 0.5rem; background: var(--app-accent-tint); border: 1px solid var(--app-accent-border); border-radius: 0.375rem; color: var(--app-accent-ink); font-size: 0.75rem; font-weight: 700; }
	.exam-date { font-size: 0.75rem; font-weight: 600; font-variant-numeric: tabular-nums; }
	.exam-time { display: block; margin-top: 0.125rem; color: var(--app-text-muted); font-size: 0.6875rem; font-weight: 400; }
	.exam-description { margin-top: 0.5rem; line-height: 1.5; color: var(--app-text-secondary); }
	.reviewer { display: grid; gap: 0.125rem; margin-bottom: 0.375rem; }
	.attention-disclosure { margin-top: 0.5rem; }
	.attention-disclosure > summary { font-size: 0.6875rem; color: var(--app-text-muted); }
	.attention-disclosure > .attention-active { color: var(--app-warning-ink); font-weight: 700; }
	.attention-editor { width: 18rem; max-width: calc(100vw - 1rem); padding: 0.75rem; color: var(--app-text); font-size: 0.8125rem; }
	.attention-preview { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; margin-top: 0.375rem; color: var(--app-warning-ink); font-size: 0.6875rem; white-space: pre-wrap; }
	.report-metrics { display: flex; flex-wrap: wrap; gap: 0.375rem; margin-bottom: 0.375rem; }
	.report-metrics > div { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem; min-width: 0; max-width: 100%; padding: 0.25rem 0.375rem; border: 1px solid var(--app-border); border-radius: 0.375rem; background: var(--app-surface); }
	.report-metrics strong { min-width: 0; font-size: 0.875rem; font-weight: 650; line-height: 1.25; font-variant-numeric: tabular-nums; }
	.report-metrics span { white-space: nowrap; font-size: 0.6875rem; color: var(--app-text-muted); }
	.signature-list { display: flex; flex-wrap: wrap; gap: 0.25rem; }
	.signature-chip { display: inline-flex; align-items: center; gap: 0.25rem; padding: 0.25rem 0.375rem; border-radius: 0.375rem; background: var(--app-surface-subtle); color: var(--app-text-secondary); font-size: 0.6875rem; font-variant-numeric: tabular-nums; }
	.signature-chip > span { font-weight: 700; }
	.signature-complete { background: var(--app-success-tint); color: var(--app-success-ink); }
	.row-actions { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.5rem; }
	.row-actions :global(.btn) { min-height: 2rem; height: auto; border-radius: 0.375rem; padding: 0.375rem 0.625rem; font-size: 0.6875rem; line-height: 1.4; font-weight: 600; }
	.report-button { display: inline-flex; justify-content: center; gap: 0.5rem; width: fit-content; min-width: 0; max-width: 100%; white-space: normal; text-align: left; }
	.quick-actions { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 0.5rem; }
	.quick-actions > :global(*) { min-width: 0; max-width: 100%; }
	.more-actions > summary { width: fit-content; }
	.action-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.375rem; width: max-content; min-width: 11rem; max-width: calc(100vw - 1rem); padding: 0.375rem; }
	.action-button { justify-content: flex-start; white-space: normal; text-align: left; }
	.empty-state { text-align: center; padding: 3rem 1rem !important; }
	.empty-state strong { display: block; font-size: 1rem; }
	.empty-state span { display: block; margin-top: 0.5rem; color: var(--app-text-muted); }

	/* Wide monitors: lay each cell's details out horizontally so rows are about two lines tall,
	   instead of stacking them and leaving the extra width as empty space between columns. */
	.study-workspace { container-type: inline-size; }
	@container (min-width: 72rem) {
		.patient-column { width: 19%; }
		.examination-column { width: 18%; }
		.team-column { width: 18%; }
		.reporting-column { width: 16%; }
		.status-column { width: 11%; }
		.actions-column { width: 18%; }
		.study-table th { padding: 0.5rem 0.75rem; }
		.study-table td { padding: 0.5rem 0.75rem; }
		.patient-meta { display: inline-flex; margin: 0 0.5rem 0 0; }
		.patient-meta + .secondary-text { display: inline; }
		.exam-heading { gap: 0.5rem; align-items: baseline; }
		.exam-time { display: inline; margin: 0 0 0 0.375rem; }
		.exam-description { margin-top: 0.25rem; }
		.exam-description :global(.description-preview) { -webkit-line-clamp: 2; }
		.reviewer { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 0.375rem; margin-bottom: 0.125rem; }
		.reviewer > div { display: flex; flex-wrap: wrap; gap: 0 0.375rem; }
		.attention-disclosure { display: inline-block; margin-top: 0.125rem; }
		.attention-preview { -webkit-line-clamp: 1; margin-top: 0.125rem; }
		.row-actions { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 0.375rem; }
		.quick-actions { gap: 0.375rem; }
		.quick-actions > :global(.mb-2) { margin-bottom: 0; }
		.row-actions :global(.btn) { min-height: 1.75rem; padding: 0.25rem 0.5rem; }
	}

	@media (max-width: 640px) {
		.worklist-toolbar { padding: 1rem; }
		.status-navigation { padding: 0.75rem 1rem; }
		.toolbar-caption { max-width: 17rem; }
	}
</style>
