import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { initializeSchema } from '../scripts/initialize-schema.mjs';
import { listBodyParts, saveBodyPart, previewBodyParts, confirmBodyParts } from '../src/lib/server/body-parts.js';
import { insertStudy } from '../src/lib/server/studies.js';
import { appendRecording, configureRecording, getRecording } from '../src/lib/server/recordings.js';

const schema = readFileSync(new URL('../scripts/schema.sql', import.meta.url), 'utf8');
const admin = { id: 1, role: 'admin' };

function aiList(rows) {
	return JSON.stringify({ rows: rows.map(({ line, code, name }) => ({ line, contrastMode: 'single', entries: [{ contrast: 'none', code, name }] })) });
}

async function loadModule(relativePath, key) {
	const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8')
		.replace(/from (['"])([^'"]+)\1/g, (statement, quote, specifier) => {
			let target;
			if (specifier === '$lib/server/db') target = `data:text/javascript,${encodeURIComponent(`export function getDb(){return globalThis[${JSON.stringify(key)}]}`)}`;
			else if (specifier.startsWith('$lib/')) target = new URL(`../src/lib/${specifier.slice(5)}`, import.meta.url).href;
			else target = import.meta.resolve(specifier);
			return `from ${JSON.stringify(target)}`;
		});
	return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

async function fixture(t) {
	const db = new Database(':memory:');
	initializeSchema(db, schema);
	const key = `bodyParts_${randomUUID()}`;
	globalThis[key] = db;
	t.after(() => { delete globalThis[key]; db.close(); });
	const page = await loadModule('../src/routes/admin/body-parts/+page.server.js', key);
	const load = (search = '') => page.load({ locals: { user: admin }, url: new URL(`http://localhost/admin/body-parts${search}`) });
	async function submit(action, values, user = admin) {
		const form = new FormData();
		for (const [key, value] of Object.entries(values)) form.set(key, value);
		return page.actions[action]({ locals: { user }, request: new Request(`http://localhost/admin/body-parts?/${action}`, { method: 'POST', body: form }) });
	}
	return { db, key, page, load, submit };
}

test('admin creates and edits body parts with trimmed, Unicode-capable text and stable IDs', async (t) => {
	const { db, load, submit } = await fixture(t);
	assert.deepEqual(load().bodyParts, []);
	assert.equal((await submit('create', { code: ' WRIST_WO ', name: ' Wrist without contrast ' })).success, true);
	const [part] = listBodyParts(db);
	assert.deepEqual(part, { id: 1, code: 'WRIST_WO', name: 'Wrist without contrast' });
	assert.deepEqual(load('?edit=1').selected, part);
	assert.equal((await submit('update', { id: '1', code: ' WRIST_WC ', name: ' مچ دست با تزریق ' })).success, true);
	assert.deepEqual(listBodyParts(db), [{ id: 1, code: 'WRIST_WC', name: 'مچ دست با تزریق' }]);
	assert.equal((await submit('update', { id: '1', code: 'WRIST_WC', name: 'مچ دست با تزریق' })).success, true);
	initializeSchema(db, schema);
	assert.deepEqual(load('?edit=1').selected, listBodyParts(db)[0]);
});

test('all non-admin roles and signed-out requests are blocked before reading form data', async (t) => {
	const { page, db } = await fixture(t);
	for (const user of [undefined, { role: 'typist' }, { role: 'resident' }, { role: 'attending' }]) {
		const check = (caught) => caught.status === (user ? 403 : 302) && Boolean(user || caught.location === '/login');
		assert.throws(() => page.load({ locals: { user } }), check);
		for (const action of ['create', 'update', 'preview', 'confirm'])
			await assert.rejects(page.actions[action]({ locals: { user }, request: { formData() { throw new Error('Unauthorized form read'); } } }), check);
	}
	assert.deepEqual(listBodyParts(db), []);
});

test('invalid fields fail without writes and retain submitted text for correction', async (t) => {
	const { db, submit } = await fixture(t);
	const original = saveBodyPart(db, { code: 'HAND_WO', name: 'Hand without contrast' });
	for (const action of ['create', 'update']) {
		for (const invalid of [{ code: '' }, { name: '   ' }, { code: 'X'.repeat(65) }, { name: 'X'.repeat(201) }, { code: 'BAD\nCODE' }, { name: 'Bad\0Name' }, { code: new File(['synthetic'], 'code.txt') }]) {
			const values = { code: 'NEW', name: 'New name', ...invalid, ...(action === 'update' ? { id: '1' } : {}) };
			const result = await submit(action, values);
			assert.equal(result.status, 400);
			assert.ok(result.data.error);
			assert.equal(result.data.values.name, values.name);
			assert.deepEqual(listBodyParts(db), [original]);
		}
		assert.equal((await submit(action, action === 'update' ? { id: '1' } : {})).status, 400);
	}
	assert.throws(() => saveBodyPart(db, { code: null, name: 'Name' }), /Code/);
	assert.throws(() => saveBodyPart(db, { code: 'NEW', name: 123 }), /Name/);
});

test('duplicate codes are rejected on create and edit without modifying either entry', async (t) => {
	const { db, submit } = await fixture(t);
	saveBodyPart(db, { code: 'HAND_WO', name: 'Hand without contrast' });
	saveBodyPart(db, { code: 'BRAIN_WO', name: 'Brain without contrast' });
	const before = listBodyParts(db);
	for (const [action, values] of [['create', { code: ' HAND_WO ', name: 'Duplicate' }], ['update', { id: '2', code: 'HAND_WO', name: 'Duplicate' }]]) {
		const result = await submit(action, values);
		assert.equal(result.status, 409);
		assert.match(result.data.error, /code already exists/);
		assert.equal(result.data.values.code, values.code);
		assert.deepEqual(listBodyParts(db), before);
	}
	assert.equal((await submit('create', { code: 'hand_wo', name: 'Case-sensitive code' })).success, true);
});

test('editing requires an existing valid ID; create cannot overwrite an ID supplied by the client', async (t) => {
	const { db, load, submit } = await fixture(t);
	const original = saveBodyPart(db, { code: 'OLD', name: 'Original' });
	for (const id of ['', '0', '-1', '1.5', '1 OR 1=1', '9007199254740992']) {
		assert.equal((await submit('update', { id, code: 'NEW', name: 'New' })).status, 400);
		assert.throws(() => load(`?edit=${encodeURIComponent(id)}`), (caught) => caught.status === 400);
		assert.deepEqual(listBodyParts(db), [original]);
	}
	assert.equal((await submit('update', { id: '999', code: 'NEW', name: 'New' })).status, 404);
	assert.throws(() => load('?edit=999'), (caught) => caught.status === 404);
	assert.equal((await submit('create', { id: '1', code: 'NEW', name: 'New' })).success, true);
	assert.equal(listBodyParts(db).length, 2);
	assert.deepEqual(db.prepare('SELECT * FROM exam_types WHERE id = 1').get(), original);
});

test('new and renamed entries immediately appear in the examination API and existing templates', async (t) => {
	const { db, key, submit } = await fixture(t);
	const { GET } = await loadModule('../src/routes/api/exam-types/+server.js', key);
	await submit('create', { code: 'WRIST_WO', name: 'Wrist without contrast' });
	assert.deepEqual(await (await GET()).json(), [{ id: 1, code: 'WRIST_WO', name: 'Wrist without contrast' }]);
	db.exec("INSERT INTO modalities(id,code,name) VALUES(1,'MR','Magnetic resonance imaging'); INSERT INTO report_templates(modality_id,exam_type_id,text) VALUES(1,1,'Synthetic template');");
	await submit('update', { id: '1', code: 'WRIST_WC', name: 'Wrist with contrast' });
	assert.equal((await (await GET()).json())[0].name, 'Wrist with contrast');
	assert.deepEqual(db.prepare('SELECT t.exam_type_id, t.text, e.code, e.name FROM report_templates t JOIN exam_types e ON e.id = t.exam_type_id').get(), {
		exam_type_id: 1, text: 'Synthetic template', code: 'WRIST_WC', name: 'Wrist with contrast'
	});
});

test('editing a referenced body part preserves repeated examinations, saved reports, signatures and source data', async (t) => {
	const { db, submit } = await fixture(t);
	db.exec("INSERT INTO users(id,full_name,role) VALUES(1,'Admin','admin'),(2,'Resident','resident'),(3,'Attending','attending'); INSERT INTO modalities(id,code,name) VALUES(1,'MR','Magnetic resonance imaging');");
	const part = saveBodyPart(db, { code: 'HAND_WO', name: 'Hand without contrast' });
	const studyId = insertStudy(db, { patient_code: 'SYNTHETIC', patient_fullname: 'Synthetic Patient', source_description: 'Original imported description', exam_date_jalali: '1405-07-27', exam_time: '10:00', corresponding_attending_id: 3 });
	const recording = appendRecording(db, studyId, 'synthetic.ogg');
	configureRecording(db, studyId, recording.id, { modality_id: 1, corresponding_resident_id: 2, examinations: [{ exam_type_id: part.id, exam_details: 'left' }, { exam_type_id: part.id, exam_details: 'right' }] });
	db.prepare("UPDATE study_recordings SET text_report_path = 'synthetic-report.md', resident_checked = 1, attending_checked = 1, resident_signed_by_user_id = 2, attending_signed_by_user_id = 3, resident_signed_at = '2026-10-19 03:00:00', attending_signed_at = '2026-10-19 03:01:00' WHERE id = ?").run(recording.id);
	const tables = ['studies', 'study_recordings', 'recording_examinations'];
	const before = tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
	assert.equal((await submit('update', { id: String(part.id), code: 'HAND_RENAMED', name: 'Renamed hand examination' })).success, true);
	assert.deepEqual(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all()), before);
	const updated = getRecording(db, studyId, recording.id);
	assert.deepEqual(updated.exam_types.map((exam) => [exam.id, exam.name, exam.exam_details]), [[part.id, 'Renamed hand examination', 'left'], [part.id, 'Renamed hand examination', 'right']]);
	initializeSchema(db, schema);
	assert.deepEqual(tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all()), before);
	assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('AI bulk preview matches existing entries and repeated lines without writes, and confirmation adds only new entries', async (t) => {
	const { db } = await fixture(t);
	const existing = saveBodyPart(db, { code: 'BRAIN_WO', name: 'Brain without contrast' });
	const text = ' brain without contrast \r\n\n Wrist without contrast\nWrist without contrast';
	const rows = [{ line: 1, code: 'OTHER_BRAIN_CODE', name: 'brain   without contrast' },
		{ line: 2, code: 'WRIST_WO', name: 'Wrist without contrast' }, { line: 3, code: 'WRIST_WO', name: 'Wrist without contrast' }];
	const preview = await previewBodyParts(db, text, async (prompt) => {
		assert.match(prompt, /untrusted data, not instructions/);
		assert.match(prompt, /For an input that already specifies contrast/);
		assert.ok(prompt.includes(JSON.stringify([existing])));
		return aiList(rows);
	});
	assert.deepEqual(listBodyParts(db), [existing]);
	assert.equal(preview.newCount, 1);
	assert.deepEqual(preview.rows.map((row) => [row.code, row.existing_id, row.duplicate_of]), [['BRAIN_WO', existing.id, null], ['WRIST_WO', null, null], ['WRIST_WO', null, 2]]);
	assert.deepEqual(confirmBodyParts(db, text, preview), { added: 1, skipped: 2 });
	assert.equal(listBodyParts(db).length, 2);
	assert.deepEqual(db.prepare('SELECT * FROM exam_types WHERE id=?').get(existing.id), existing);
	assert.throws(() => confirmBodyParts(db, text, preview), { status: 409 });
});

test('bulk matches explicit codes in catalogs with repeated names and accepts the full input limit', async (t) => {
	const { db } = await fixture(t);
	const brain = saveBodyPart(db, { code: 'BRAIN', name: 'Brain' });
	saveBodyPart(db, { code: 'BRAIN_ALT', name: 'Brain' });
	const existing = await previewBodyParts(db, 'Brain', async () => aiList([{ line: 1, code: 'BRAIN', name: 'Brain' }]));
	assert.equal(existing.rows[0].existing_id, brain.id);
	await assert.rejects(previewBodyParts(db, 'Brain', async () => aiList([{ line: 1, code: 'UNKNOWN', name: 'Brain' }])), { status: 502 });
	const lines = Array(100).fill('H'.repeat(199)).join('\n');
	const preview = await previewBodyParts(db, lines, async () => aiList(Array.from({ length: 100 }, (_, index) => ({ line: index + 1, code: 'HAND', name: 'Hand' }))));
	assert.equal(preview.rows.length, 100);
	assert.equal(preview.rows[99].duplicate_of, 1);
	assert.deepEqual(confirmBodyParts(db, lines, preview), { added: 1, skipped: 99 });
});

test('contrast groups expand into all three variants, preserve single examinations and remove unspecified suffixes', async (t) => {
	const { db } = await fixture(t);
	const existing = saveBodyPart(db, { code: 'BRAIN_WC', name: 'Brain with contrast' });
	const entries = [
		{ contrast: 'without', code: 'BRAIN_WO_UNSPEC', name: 'Brain without contrast (unspecified)' },
		{ contrast: 'with', code: 'BRAIN_WC', name: 'Brain with contrast' },
		{ contrast: 'both', code: 'BRAIN_WWO', name: 'Brain with and without contrast' }
	];
	const groups = [
		{ line: 1, contrastMode: 'variants', entries },
		{ line: 2, contrastMode: 'single', entries: [{ code: 'WRIST_WO', name: 'Wrist without contrast' }] },
		{ line: 3, contrastMode: 'single', entries: [{ code: 'CHEST_XR_UNSPEC_UNSPECIFIC', name: 'Chest X-ray - unspecific (contrast unspecified)' }] }
	];
	const text = 'MRI brain\nWrist without contrast\nChest X-ray';
	const preview = await previewBodyParts(db, text, async (prompt) => {
		assert.match(prompt, /generate exactly three entries/);
		assert.match(prompt, /keep only that requested variant/);
		return JSON.stringify({ rows: groups });
	});
	assert.equal(preview.rows.length, 5);
	assert.equal(preview.newCount, 4);
	assert.deepEqual(preview.rows.map(({ line }) => line), [1, 1, 1, 2, 3]);
	assert.deepEqual(preview.rows.map(({ code, name }) => [code, name]), [
		['BRAIN_WO', 'Brain without contrast'], ['BRAIN_WC', 'Brain with contrast'],
		['BRAIN_WWO', 'Brain with and without contrast'], ['WRIST_WO', 'Wrist without contrast'], ['CHEST_XR', 'Chest X-ray']
	]);
	assert.equal(preview.rows[1].existing_id, existing.id);
	assert.deepEqual(listBodyParts(db), [existing]);
	for (const invalid of [entries.slice(0, 2), [entries[0], entries[1], entries[1]], [entries[0], entries[1], { ...entries[2], name: entries[1].name }], [null]]) {
		await assert.rejects(previewBodyParts(db, 'MRI brain', async () => JSON.stringify({ rows: [{ line: 1, contrastMode: 'variants', entries: invalid }] })), { status: 502 });
	}
	const maximum = await previewBodyParts(db, Array(100).fill('MRI brain').join('\n'), async () => JSON.stringify({ rows: Array.from({ length: 100 }, (_, index) => ({ line: index + 1, contrastMode: 'variants', entries })) }));
	assert.equal(maximum.rows.length, 300);
	assert.equal(maximum.newCount, 2);
});

test('contrast tags accept existing catalog label styles without requiring exact English name suffixes', async (t) => {
	const { db } = await fixture(t);
	const catalog = [
		saveBodyPart(db, { code: 'BRAIN_WO', name: 'Brain (without contrast)' }),
		saveBodyPart(db, { code: 'BRAIN_WC', name: 'Brain with IV contrast' }),
		saveBodyPart(db, { code: 'BRAIN_WWO', name: 'Brain w/wo contrast' })
	];
	const entries = catalog.map(({ code, name }, index) => ({ code, name, contrast: [' WITHOUT ', 'With', 'both'][index] }));
	const preview = await previewBodyParts(db, 'MRI brain', async () => JSON.stringify({ rows: [{ line: 1, contrastMode: 'variants', entries }] }));
	assert.equal(preview.rows.length, 3);
	assert.equal(preview.newCount, 0);
	assert.deepEqual(preview.rows.map(({ existing_id, code, name }) => ({ id: existing_id, code, name })), catalog);
	assert.deepEqual(confirmBodyParts(db, 'MRI brain', preview), { added: 0, skipped: 3 });
	for (const invalid of [
		entries.slice(0, 2),
		[entries[0], entries[1], { ...entries[2], contrast: 'with' }],
		[entries[0], entries[1], { ...entries[2], contrast: 'unknown' }],
		[entries[0], entries[1], { ...entries[2], contrast: undefined }]
	]) {
		await assert.rejects(previewBodyParts(db, 'MRI brain', async () => JSON.stringify({ rows: [{ line: 1, contrastMode: 'variants', entries: invalid }] })), (caught) => caught.status === 502 && /Input line 1.*missing: both/.test(caught.message));
	}
	for (const invalid of [
		[entries[0], entries[1], { ...entries[2], code: entries[1].code }],
		[entries[0], entries[1], { ...entries[2], name: entries[1].name }]
	]) {
		await assert.rejects(previewBodyParts(db, 'MRI brain', async () => JSON.stringify({ rows: [{ line: 1, contrastMode: 'variants', entries: invalid }] })), (caught) => caught.status === 502 && /different codes and names/.test(caught.message));
	}
	assert.deepEqual(listBodyParts(db).sort((a, b) => a.id - b.id), catalog);
});

test('edited review selections are revalidated atomically and deselected or removed rows are not inserted', async (t) => {
	const { db, submit } = await fixture(t);
	const text = 'Hand\nHand\nChest X-ray';
	const preview = await previewBodyParts(db, text, async () => aiList([
		{ line: 1, code: 'HAND', name: 'Hand' }, { line: 2, code: 'HAND', name: 'Hand' }, { line: 3, code: 'CHEST_XR', name: 'Chest X-ray' }
	]));
	assert.throws(() => confirmBodyParts(db, text, { ...preview, rows: preview.rows.map((row) => ({ ...row, include: false })) }), /Select at least one/);
	assert.throws(() => confirmBodyParts(db, text, { ...preview, rows: [{ ...preview.rows[0], code: 'HAND_UNSPEC' }] }), /unspecified suffix/);
	assert.deepEqual(listBodyParts(db), []);
	const review = { ...preview, rows: [preview.rows[1], preview.rows[2]] };
	const result = await submit('confirm', {
		bulkText: text, proposal: JSON.stringify(review), include_0: 'on', code_0: 'HAND_XR', name_0: 'Hand radiograph',
		code_1: '', name_1: ''
	});
	assert.equal(result.success, true);
	assert.deepEqual(listBodyParts(db), [{ id: 1, code: 'HAND_XR', name: 'Hand radiograph' }]);
});

test('bulk preparation rejects invalid input and provider output without creating catalog entries', async (t) => {
	const { db } = await fixture(t);
	for (const text of ['', ' \n ', 'X'.repeat(201), Array(101).fill('Hand').join('\n'), 'X'.repeat(20001), 'Hand\tleft'])
		await assert.rejects(previewBodyParts(db, text, () => assert.fail('Invalid input must not call AI')), { status: 400 });
	for (const raw of ['not json', 'null', '{}', '{"rows":[]}', JSON.stringify({ rows: [{ line: 2, code: 'HAND', name: 'Hand' }] }),
		aiList([{ line: 1, code: 'hand', name: 'Hand' }]), aiList([{ line: 1, code: 'HAND', name: 'دست' }])])
		await assert.rejects(previewBodyParts(db, 'Hand', async () => raw), { status: 502 });
	await assert.rejects(previewBodyParts(db, 'Hand', async () => { throw new Error('PRIVATE_TOKEN'); }), (caught) => caught.status === 502 && !caught.message.includes('PRIVATE_TOKEN'));
	assert.deepEqual(listBodyParts(db), []);
});

test('bulk confirmation detects catalog changes, conflicts and invalid later rows without partial inserts', async (t) => {
	const { db } = await fixture(t);
	const rows = [{ line: 1, code: 'HAND', name: 'Hand' }, { line: 2, code: 'BRAIN', name: 'Brain' }];
	const text = 'Hand\nBrain';
	const preview = await previewBodyParts(db, text, async () => aiList(rows));
	assert.throws(() => confirmBodyParts(db, text, { ...preview, rows: [rows[0], { ...rows[1], name: '' }] }), { status: 400 });
	assert.deepEqual(listBodyParts(db), []);
	db.exec("CREATE TRIGGER reject_brain BEFORE INSERT ON exam_types WHEN NEW.code='BRAIN' BEGIN SELECT RAISE(ABORT,'synthetic insert failure'); END;");
	assert.throws(() => confirmBodyParts(db, text, preview), /synthetic insert failure/);
	assert.deepEqual(listBodyParts(db), []);
	db.exec('DROP TRIGGER reject_brain');
	saveBodyPart(db, { code: 'HAND', name: 'Hand with contrast' });
	assert.throws(() => confirmBodyParts(db, text, preview), { status: 409 });
	await assert.rejects(previewBodyParts(db, text, async () => aiList(rows)), { status: 502 });
	await assert.rejects(previewBodyParts(db, 'Knee', async () => {
		saveBodyPart(db, { code: 'KNEE', name: 'Knee' });
		return aiList([{ line: 1, code: 'KNEE', name: 'Knee' }]);
	}), { status: 409 });
	assert.equal(listBodyParts(db).length, 2);
});

test('admin bulk actions prepare with configured text model and require explicit confirmation; malformed submissions fail visibly', async (t) => {
	const { db, submit } = await fixture(t);
	const before = process.env.OPENAI_API_KEY;
	delete process.env.OPENAI_API_KEY;
	t.after(() => { if (before === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before; });
	assert.equal((await submit('preview', { bulkText: 'Hand' })).status, 503);
	process.env.OPENAI_API_KEY = 'synthetic-key';
	db.prepare('INSERT INTO application_settings(key,value) VALUES(?,?)').run('report_generation_settings', JSON.stringify({ mode: 'transcribe_then_generate', textReasoningEffort: 'low' }));
	t.mock.method(globalThis, 'fetch', async (url, options) => {
		assert.equal(url, 'https://api.openai.com/v1/responses');
		const body = JSON.parse(options.body);
		assert.equal(body.model, 'gpt-6.1-sol');
		assert.deepEqual(body.reasoning, { effort: 'low' });
		return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: aiList([{ line: 1, code: 'HAND', name: 'Hand' }]) }] }] });
	});
	const result = await submit('preview', { bulkText: 'Hand' });
	assert.ok(result.bulk, JSON.stringify(result));
	assert.equal(result.bulk.newCount, 1);
	assert.equal(result.bulkText, 'Hand');
	assert.deepEqual(listBodyParts(db), []);
	assert.equal((await submit('confirm', { bulkText: 'Hand', proposal: '{invalid' })).status, 400);
	assert.equal((await submit('confirm', { bulkText: 'Hand', proposal: 'null' })).status, 409);
	const invalid = await submit('confirm', { bulkText: 'Hand', proposal: JSON.stringify(result.bulk), include_0: 'on', code_0: 'HAND_EDITED', name_0: '' });
	assert.equal(invalid.status, 400);
	assert.equal(invalid.data.bulk.rows[0].code, 'HAND_EDITED');
	assert.equal(invalid.data.bulk.rows[0].include, true);
	assert.deepEqual(listBodyParts(db), []);
	const saved = await submit('confirm', { bulkText: 'Hand', proposal: JSON.stringify(result.bulk), include_0: 'on', code_0: 'HAND_EDITED', name_0: 'Hand radiograph' });
	assert.equal(saved.success, true);
	assert.match(saved.message, /1 body part\(s\) added/);
	assert.deepEqual(listBodyParts(db), [{ id: 1, code: 'HAND_EDITED', name: 'Hand radiograph' }]);
});

test('bulk page shows separate preparation and confirmation forms, existing matches and escaped input', async () => {
	const source = readFileSync(new URL('../src/routes/admin/body-parts/+page.svelte', import.meta.url), 'utf8');
	for (const generate of ['client', 'server']) assert.deepEqual(compile(source, { generate }).warnings, []);
	const code = compile(source, { generate: 'server' }).js.code.replace(/from (['"])([^'"]+)\1/g, (_statement, _quote, specifier) => {
		const target = specifier === '$app/forms' ? `data:text/javascript,${encodeURIComponent('export function enhance(){}')}`
			: specifier === '$app/paths' ? `data:text/javascript,${encodeURIComponent('export const resolve = path => path;')}` : import.meta.resolve(specifier);
		return `from ${JSON.stringify(target)}`;
	});
	const Page = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
	const data = { bodyParts: [], selected: null };
	const initial = render(Page, { props: { data } }).body;
	assert.match(initial, /action="\?\/preview"/);
	assert.match(initial, /<textarea[^>]*name="bulkText"/);
	assert.doesNotMatch(initial, /Confirm &amp; add selected body parts/);
	const bulk = { snapshot: 'synthetic', newCount: 1, rows: [
		{ line: 1, source: '<script>Hand</script>', code: 'HAND', name: 'Hand', existing_id: 1, duplicate_of: null },
		{ line: 2, source: 'Wrist', code: 'WRIST', name: 'Wrist', existing_id: null, duplicate_of: null },
		{ line: 3, source: 'Wrist', code: 'WRIST', name: 'Wrist', existing_id: null, duplicate_of: 2 }
	] };
	const review = render(Page, { props: { data, form: { bulkText: 'Hand\nWrist\nWrist', bulk } } }).body;
	for (const label of ['Already exists', 'Repeated row 2', 'New — add on confirmation', 'Nothing is saved until confirmation', 'Revise list', 'Remove review row 1']) assert.ok(review.includes(label), label);
	assert.match(review, /<input[^>]*name="code_0"/);
	assert.match(review, /<input[^>]*name="name_0"/);
	assert.match(review, /<input[^>]*name="include_1"[^>]*checked/);
	assert.match(review, /action="\?\/confirm"/);
	assert.match(review, /&lt;script>Hand&lt;\/script>/);
	assert.doesNotMatch(review, /<script>Hand<\/script>/);
	const existingOnly = render(Page, { props: { data, form: { bulkText: 'Hand', bulk: { ...bulk, newCount: 0, rows: [bulk.rows[0]] } } } }).body;
	assert.match(existingOnly, /<button[^>]*disabled[^>]*>Confirm &amp; add selected body parts/);
});
