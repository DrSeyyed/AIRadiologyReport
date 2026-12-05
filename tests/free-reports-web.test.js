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

test('standalone worklist renders owner/admin columns, first-voice date, actions and pagination accessibly', async () => {
	const data = { user: { role: 'attending' }, page: 2, totalPages: 3, total: 41, rows: [{
		id: 8, patient_fullname: '<Synthetic patient>', patient_code: 'SYNTHETIC', exam_date_jalali: '1405-08-28', exam_time: '13:11:30',
		attending_fullname: 'Owner', recording_count: 1, report_count: 0, signed_count: 0, pending_count: 0
	}] };
	const body = await markup('routes/free-reports/+page.svelte', { data });
	for (const label of ['Extract details with AI', 'Review details', 'Recordings &amp; reports', 'Normal AI provider charges apply', '1405-08-28', '13:11:30']) assert.ok(body.includes(label), label);
	assert.match(body, /href="\/free-reports\?page=1"/);
	assert.match(body, /href="\/free-reports\?page=3"/);
	assert.match(body, /&lt;Synthetic patient/);
	assert.doesNotMatch(body, /<Synthetic patient>|<th>Attending<\/th>/);
	assert.match(await markup('routes/free-reports/+page.svelte', { data: { ...data, user: { role: 'admin' } } }), /<th>Attending<\/th>/);
	const locked = await markup('routes/free-reports/+page.svelte', { data: { ...data, rows: [{ ...data.rows[0], pending_count: 1 }] } });
	assert.match(locked, /disabled[^>]*>Extract details with AI/);
	assert.match(locked, /1 audio pending/);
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

test('review opens with the reactive proposal passed by the worklist after extraction or manual review', async () => {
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
