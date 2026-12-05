import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, compileModule } from 'svelte/compiler';
import { render } from 'svelte/server';

const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const root = new URL('../src/', import.meta.url);
const cache = new Map();
function component(relativePath) {
	if (cache.has(relativePath)) return cache.get(relativePath);
	const file = new URL(relativePath, root);
	const source = readFileSync(file, 'utf8');
	for (const generate of ['client', 'server']) assert.deepEqual(compile(source, { filename: file.pathname, generate }).warnings, []);
	const code = compile(source, { filename: file.pathname, generate: 'server' }).js.code.replace(/from (['"])([^'"]+)\1/g, (_statement, _quote, specifier) => {
		const target = specifier === '$app/paths' ? moduleUrl('export const resolve = (path) => path;')
			: specifier === '$app/navigation' ? moduleUrl('export async function invalidateAll() {}')
				: specifier === '$app/state' ? moduleUrl('export const page = { url: new URL("http://localhost/free-reports") };')
					: specifier === '$lib/time.client' ? moduleUrl(`import { writable } from ${JSON.stringify(import.meta.resolve('svelte/store'))}; export const date = writable('1405-08-28'); export const time = writable('13:11:30');`)
				: specifier.endsWith('RecordingsModal.svelte') ? moduleUrl('export default function() {}')
					: specifier.endsWith('.svelte') ? component(specifier.startsWith('$lib/') ? `lib/${specifier.slice(5)}` : new URL(specifier, file).href.slice(root.href.length))
						: specifier.startsWith('$lib/') ? new URL(`lib/${specifier.slice(5)}`, root).href : import.meta.resolve(specifier);
		return `from ${JSON.stringify(target)}`;
	});
	const result = moduleUrl(code);
	cache.set(relativePath, result);
	return result;
}
async function markup(path, props) {
	return render((await import(component(path))).default, { props }).body;
}

test('standalone worklist reuses the study table, private actions, A/T statuses and local pagination', async () => {
	const data = { user: { id: 3, role: 'attending' }, paging: { page: 2, totalPages: 3, total: 41, rowcount: 20 }, filters: {}, rows: [{
		id: 8, patient_fullname: '<Synthetic patient>', patient_code: 'SYNTHETIC', exam_date_jalali: '1405-08-28', exam_time: '13:11:30',
		is_free_report: 1, attending_fullname: 'Owner', recording_count: 1, report_count: 0, attending_checked_count: 0, typist_checked_count: 0, pending_count: 0,
		source_description: 'Brain (Left)'
	}] };
	const body = await markup('routes/free-reports/+page.svelte', { data });
	for (const label of ['Extract details with AI', 'Edit study', 'Delete', 'Add attention note', 'Recordings &amp; reports', 'Normal AI provider charges apply', '1405-08-28', '13:11:30', 'Brain (Left)', 'All signed (A/T)']) assert.ok(body.includes(label), label);
	assert.match(body, /method="GET" action="\/free-reports"/);
	assert.match(body, /href="\/free-reports\?/);
	assert.match(body, /&lt;Synthetic patient/);
	assert.doesNotMatch(body, /<Synthetic patient>|Resident|Review details|Favorite categories|Refresh Telegram message|New Study|Import studies|href="\/studies/);
	const adminBody = await markup('routes/free-reports/+page.svelte', { data: { ...data, user: { role: 'admin' } } });
	assert.doesNotMatch(adminBody, /Refresh Telegram message|Restore study|Resident signatures/);
	const locked = await markup('routes/free-reports/+page.svelte', { data: { ...data, rows: [{ ...data.rows[0], pending_count: 1 }] } });
	assert.match(locked, /disabled[^>]*>Extract details with AI/);
	assert.match(locked, /1 audio pending/);
	const signed = await markup('routes/free-reports/+page.svelte', { data: { ...data, rows: [{ ...data.rows[0], attending_checked_count: 1, typist_checked_count: 1 }] } });
	assert.match(signed, /<tr[^>]*data-study-status="signed"/);
	assert.match(signed, /disabled[^>]*>Edit study/);
	assert.match(await markup('routes/free-reports/+page.svelte', { data: { ...data, rows: [] } }), /No free reports yet/);
});

test('review form renders ordered existing/new body parts without creating catalogs or exposing signatures', async () => {
	const body = await markup('routes/free-reports/DetailsReview.svelte', {
		context: { studyId: 8, snapshot: 'test-snapshot', proposal: {
			patient_fullname: 'Synthetic Patient', patient_code: '', patient_gender: 'unknown', patient_age: null,
			patient_age_unit: 'Y', description: '', modality_id: 1,
			examinations: [{ exam_type_id: 1, exam_details: 'Left' }, { exam_type_id: null, code: 'SPINE', name: 'Spine', exam_details: '' }]
		} }, modalities: [{ id: 1, code: 'MR', name: 'MRI' }], examTypes: [{ id: 1, code: 'BRAIN', name: 'Brain' }], onSaved() {}, onClose() {}
	});
	assert.match(body, /role="dialog" aria-modal="true" aria-labelledby="free-details-title"/);
	assert.match(body, /Nothing is saved and no body parts are created until confirmation/);
	assert.match(body, /Confirm &amp; save details/);
	assert.match(body, /Move body part 1 down/);
	assert.match(body, /Move body part 2 up/);
	assert.match(body, /Brain \(BRAIN\)/);
	assert.match(body, /value="SPINE"/);
	assert.doesNotMatch(body, /Resident signature|Typist signature/);
});

test('shared free-study editor keeps first-voice fields and owner fixed, without a separate study description', async () => {
	const body = await markup('routes/studies/EditStudyModal.svelte', {
		data: { modalities: [{ id: 1, code: 'MR', name: 'MRI' }], users: [{ id: 3, full_name: 'Owner', role: 'attending' }] },
		study: { id: 8, is_free_report: 1, patient_fullname: 'Synthetic Patient', patient_code: 'FREE-8', exam_date_jalali: '1405-08-28', exam_time: '13:11:30', modality_id: 1, corresponding_attending_id: 3 },
		onClose() {}, onSaved() {}
	});
	assert.match(body, /value="1405-08-28"[^>]*readonly/);
	assert.match(body, /value="13:11:30"[^>]*readonly/);
	assert.equal((body.match(/<select[^>]*disabled/g) || []).length, 2);
	assert.doesNotMatch(body, /<textarea/);
	assert.match(body, /Edit modality, body parts and reporting details in Recordings &amp; reports/);
	assert.match(body, /<option value="3" selected="">Owner<\/option>/);
	assert.match(body, /value="Synthetic Patient"/);
});

test('review opens with the reactive proposal passed by the worklist after extraction', async () => {
	const state = compileModule('export function reactive(value) { let state = $state(value); return state; }', {
		filename: 'review-state.svelte.js', generate: 'client'
	}).js.code.replace(/from (['"])([^'"]+)\1/g, (_statement, _quote, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
	const { reactive } = await import(moduleUrl(state));
	const context = reactive({ studyId: 8, snapshot: 'test-snapshot', proposal: {
		patient_fullname: 'Synthetic Patient', patient_code: '', patient_gender: 'unknown', patient_age: null,
		patient_age_unit: 'Y', description: '', modality_id: 1,
		examinations: [{ exam_type_id: 1, exam_details: 'Left' }]
	} });
	const body = await markup('routes/free-reports/DetailsReview.svelte', {
		context, modalities: [{ id: 1, code: 'MR', name: 'MRI' }],
		examTypes: [{ id: 1, code: 'BRAIN', name: 'Brain' }], onSaved() {}, onClose() {}
	});
	assert.match(body, /role="dialog"/);
	assert.match(body, /value="Synthetic Patient"/);
	assert.match(body, /value="Left"/);
});
