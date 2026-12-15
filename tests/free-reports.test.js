import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { initializeSchema } from '../scripts/initialize-schema.mjs';
import { queueFreeReportVoice, handleFreeReportMessage } from '../src/lib/server/free-report-telegram.js';
import { processVoiceJob, queueVoiceReply } from '../src/lib/server/voice-worker.js';
import { requestTelegramVoiceDeletion, processTelegramVoiceDeletion } from '../src/lib/server/telegram-voice-deletion.js';
import { assertStudyAccess, assertStudyRouteAccess } from '../src/lib/server/study-access.js';
import { getFreeReport, listFreeReports, extractFreeReportDetails, saveFreeReportDetails, freeReportSnapshot, updateFreeReportStudy } from '../src/lib/server/free-reports.js';
import { configureRecording, signRecording, assertRecordingReviewers } from '../src/lib/server/recordings.js';
import { sendStudyMessage, syncStudyMessage } from '../src/lib/server/telegram.js';
import { deleteStudy } from '../src/lib/server/study-deletion.js';
import { getStudyStatistics } from '../src/lib/server/study-statistics.js';
import { searchPathologyReports } from '../src/lib/server/pathology-search.js';
import { saveStudyFavorite } from '../src/lib/server/study-favorites.js';
import { processRecording, transcribeRecording } from '../src/lib/server/recording-processing.js';
import { setReportGenerationSettings } from '../src/lib/server/report-generation-settings.js';

const schema = readFileSync(new URL('../scripts/schema.sql', import.meta.url), 'utf8');
const attending = { id: 3, role: 'attending' };
const admin = { id: 1, role: 'admin' };
const firstDate = Date.parse('2026-11-19T09:41:30Z') / 1000;
const voice = (id = 42, reply = null, sender = 300) => ({
	message_id: id, date: firstDate, chat: { id: sender, type: 'private' }, from: { id: sender, is_bot: false },
	voice: { file_id: `synthetic-${id}` }, ...(reply ? { reply_to_message: { message_id: reply } } : {})
});
const proposal = () => ({
	patient_fullname: 'Synthetic Patient', patient_code: '', patient_gender: 'unknown', patient_age: null,
	patient_age_unit: 'Y', description: '', modality_id: 1,
	examinations: [{ exam_type_id: 1, exam_details: 'left' }, { exam_type_id: null, code: 'SPINE', name: 'Spine', exam_details: '' }]
});

function fixture(t, source = schema) {
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	db.exec(source);
	const directory = mkdtempSync(join(tmpdir(), 'free-report-'));
	t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
	db.exec(`INSERT INTO users(id,full_name,role,telegram_user_id) VALUES
		(1,'Administrator','admin','100'),(2,'Resident','resident','200'),(3,'Attending','attending','300'),
		(4,'Other attending','attending','400'),(5,'Typist','typist','500');
		INSERT INTO telegram_registrations(telegram_user_id,full_name,role,username,step,user_id)
		SELECT telegram_user_id,full_name,role,'synthetic-'||id,'approved',id FROM users WHERE role != 'admin';
		INSERT INTO modalities VALUES(1,'MR','MRI'); INSERT INTO exam_types VALUES(1,'BRAIN','Brain');
		INSERT INTO report_templates(modality_id,exam_type_id,text) VALUES(1,1,'Normal structures.');
		INSERT INTO studies(id,patient_code,patient_fullname,exam_date_jalali,exam_time,telegram_message_id)
		VALUES(1,'NORMAL','Ordinary Patient','1405-08-28','09:00:00','42');`);
	t.mock.method(console, 'info', () => {});
	const work = (download = async (_file, path) => { writeFileSync(path, 'synthetic audio'); return path; }) =>
		processVoiceJob(db, download, async () => {}, directory, 0, async () => {});
	const root = () => queueFreeReportVoice(db, voice(), 0).studyId;
	const attached = async () => { const id = root(); await work(); return getFreeReport(db, id, attending); };
	return { db, root, work, attached, directory };
}

test('private roots are atomic, dated by original Tehran send time, independent and durably deduplicated', async (t) => {
	const { db, root } = fixture(t);
	const id = root();
	const study = getFreeReport(db, id, attending);
	assert.equal(study.free_report_created_at, firstDate);
	assert.equal(study.exam_date_jalali, '1405-08-28');
	assert.equal(study.exam_time, '13:11:30');
	assert.equal(study.free_report_owner_id, attending.id);
	assert.equal(study.telegram_message_id, null);
	assert.equal(root(), id);
	assert.equal(db.prepare('SELECT count(*) n FROM pending_voice').get().n, 1);
	assert.notEqual(queueFreeReportVoice(db, voice(43), 0).studyId, id);
	db.prepare('DELETE FROM studies WHERE id = ?').run(id);
	assert.deepEqual(queueFreeReportVoice(db, voice(), 0), { studyId: null, duplicate: true });
	assert.equal(db.prepare('SELECT count(*) n FROM studies WHERE is_free_report=1').get().n, 1);
	assert.throws(() => queueFreeReportVoice(db, { ...voice(44), date: undefined }, 0), /send time/);
	assert.throws(() => queueFreeReportVoice(db, { ...voice(44), voice: { file_id: '' } }, 0), /audio file/);
	assert.equal(db.prepare('SELECT count(*) n FROM studies WHERE is_free_report=1').get().n, 1);
});

test('only original private messages from approved attendings create studies; acknowledgement failure cannot duplicate', async (t) => {
	const { db } = fixture(t);
	for (const sender of [100, 200, 500, 999]) assert.throws(() => queueFreeReportVoice(db, voice(42, null, sender), 0), { status: 403 });
	for (const message of [{ ...voice(), edit_date: firstDate }, { ...voice(), chat: { id: -100, type: 'supergroup' } }, { ...voice(), from: { id: 300, is_bot: true } }])
		assert.equal(await handleFreeReportMessage(db, message), false);
	const warnings = [];
	t.mock.method(console, 'warn', (message) => warnings.push(message));
	const options = { send: async () => { throw new Error('PRIVATE_PROVIDER_TOKEN'); } };
	assert.equal(await handleFreeReportMessage(db, voice(), options), true);
	assert.equal(await handleFreeReportMessage(db, voice(), options), true);
	assert.equal(db.prepare('SELECT count(*) n FROM studies WHERE is_free_report=1').get().n, 1);
	assert.equal(warnings.length, 1);
	assert.doesNotMatch(warnings.join(), /PRIVATE_PROVIDER_TOKEN/);
});

test('creation acknowledgement keeps workflow instructions without AI billing explanation', async (t) => {
	const { db } = fixture(t);
	const replies = [];
	assert.equal(await handleFreeReportMessage(db, voice(), { send: async (...args) => replies.push(args) }), true);
	assert.equal(replies.length, 1);
	assert.equal(replies[0][0], 300);
	assert.equal(replies[0][2], 42);
	assert.match(replies[0][1], /created\. Audio is queued for download/);
	assert.match(replies[0][1], /Reply to this voice to append audio; reply with \/delete to remove it\./);
	assert.doesNotMatch(replies[0][1], /charges|cost|provider/i);
});

test('private/group message ID collisions cannot attach to ordinary studies; private reply chains append to their own recording', async (t) => {
	const { db, root, work } = fixture(t);
	assert.throws(() => queueFreeReportVoice(db, voice(43, 42), 0), { status: 409 });
	const id = root();
	queueFreeReportVoice(db, voice(43, 42), 0);
	queueFreeReportVoice(db, voice(44, 43), 0);
	await work(); await work(); await work();
	const study = getFreeReport(db, id, attending);
	assert.equal(study.recordings.length, 1);
	assert.equal(study.recordings[0].audio_parts.length, 3);
	assert.equal(study.recordings[0].corresponding_resident_id, null);
	assert.equal(study.free_report_created_at, firstDate);
	assert.equal(db.prepare('SELECT count(*) n FROM study_recordings WHERE study_id=1').get().n, 0);
	assert.equal(db.prepare('SELECT count(*) n FROM study_telegram_voices WHERE study_id=?').get(id).n, 3);
	const before = db.prepare('SELECT count(*) n FROM pending_voice').get().n;
	// Even a corrupt/legacy private mapping must never turn an ordinary study into a private append target.
	db.prepare("INSERT INTO pending_voice(study_id,chat_id,reply_message_id,file_id,process_at) VALUES(1,'300',70,'synthetic',0)").run();
	assert.throws(() => queueVoiceReply(db, voice(71, 70), 0), { status: 404 });
	assert.equal(db.prepare('SELECT count(*) n FROM pending_voice').get().n, before + 1);
});

test('voice worker rechecks approval and ownership after asynchronous download', async (t) => {
	const { db, root, work } = fixture(t);
	const id = root();
	await work(async (_file, path) => {
		writeFileSync(path, 'synthetic audio');
		db.prepare('UPDATE studies SET free_report_owner_id=4 WHERE id=?').run(id);
		return path;
	});
	assert.equal(db.prepare('SELECT count(*) n FROM study_recordings').get().n, 0);
	assert.equal(db.prepare('SELECT done FROM pending_voice').get().done, 1);
	queueFreeReportVoice(db, voice(50), 0);
	db.exec("UPDATE telegram_registrations SET step='rejected' WHERE user_id=3");
	await work();
	assert.equal(db.prepare('SELECT count(*) n FROM study_recordings').get().n, 0);
});

test('free reports are visible only to their owner/admin, including orphaned studies and restricted ordinary route actions', async (t) => {
	const { db, root } = fixture(t);
	const id = root();
	queueFreeReportVoice(db, voice(42, null, 400), 0);
	assert.deepEqual(listFreeReports(db, attending).rows.map((row) => row.id), [id]);
	assert.equal(listFreeReports(db, admin).rows.length, 2);
	const study = getFreeReport(db, id, attending);
	for (const user of [{ id: 4, role: 'attending' }, { id: 2, role: 'resident' }, { id: 5, role: 'typist' }])
		assert.throws(() => assertStudyAccess(study, user), { status: 404 });
	assert.throws(() => assertStudyAccess(study, null), { status: 401 });
	for (const suffix of ['/report', '/audio', '/sign', '/recordings-other'])
		assert.throws(() => assertStudyRouteAccess(db, attending, id, suffix, 'GET'), { status: 403 });
	assert.doesNotThrow(() => assertStudyRouteAccess(db, attending, id, '', 'PATCH'));
	assert.doesNotThrow(() => assertStudyRouteAccess(db, attending, id, '/attention', 'PATCH'));
	for (const suffix of ['/telegram-refresh', '/restore', '/attention'])
		assert.throws(() => assertStudyRouteAccess(db, attending, id, suffix, 'POST'), { status: 403 });
	assert.doesNotThrow(() => assertStudyRouteAccess(db, attending, id, '/recordings/[recordingId]/audio', 'GET'));
	assert.doesNotThrow(() => assertStudyRouteAccess(db, { id: 2, role: 'resident' }, 1, '/report', 'GET'));
	db.exec('DELETE FROM users WHERE id=3');
	const orphan = getFreeReport(db, id, admin);
	assert.equal(orphan.is_free_report, 1);
	assert.equal(orphan.free_report_owner_id, null);
	assert.throws(() => getFreeReport(db, id, attending), { status: 404 });
});

test('extraction only proposes; confirmation atomically matches/creates ordered body parts and preserves first-voice date', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	let prompt;
	const result = await extractFreeReportDetails(db, study.id, attending, {
		transcribe: async () => ({ text: 'Synthetic dictation' }),
		generate: async (value) => { prompt = value; return JSON.stringify(proposal()); }
	});
	assert.match(prompt, /Available body parts:.*Brain/);
	assert.match(prompt, /Return all metadata in English/);
	assert.match(prompt, /Transliterate the dictated patient name into Latin letters/);
	assert.match(prompt, /description \(always an empty string/);
	assert.match(prompt, /not findings or a report/);
	assert.match(prompt, /Default each examination to WITHOUT contrast unless the dictation explicitly states with contrast or with and without contrast for that examination/);
	assert.match(prompt, /Do not infer contrast from findings, enhancement, diagnoses, templates or catalog availability/);
	assert.match(prompt, /For routine ultrasound, use the plain body-part name without adding "without contrast"/);
	assert.match(prompt, /Do not use an unspecified-contrast entry as a substitute/);
	assert.match(prompt, /Never use unspecified, unspecific, UNSPEC, NOS, unknown or not specified as placeholder suffixes/);
	assert.equal(db.prepare('SELECT count(*) n FROM exam_types').get().n, 1);
	assert.equal(getFreeReport(db, study.id, attending).patient_fullname, study.patient_fullname);
	result.proposal.examinations.push({ exam_type_id: null, code: 'DUPLICATE-BRAIN', name: 'brain', exam_details: 'right' });
	const saved = saveFreeReportDetails(db, study.id, attending, result);
	assert.equal(db.prepare('SELECT count(*) n FROM exam_types').get().n, 2);
	assert.equal(saved.patient_fullname, 'Synthetic Patient');
	assert.equal(saved.exam_time, '13:11:30');
	assert.equal(saved.exam_date_jalali, study.exam_date_jalali);
	assert.equal(saved.free_report_created_at, firstDate);
	assert.deepEqual(saved.recordings[0].exam_types.map((exam) => [exam.name, exam.exam_details]), [['Brain', 'left'], ['Spine', ''], ['Brain', 'right']]);
	assert.equal(saved.recordings[0].corresponding_resident_id, null);
	assert.doesNotThrow(() => assertRecordingReviewers(db, study.id, saved.recordings[0]));
});

test('extraction rejects invalid provider output, provider failure and concurrent edits without saving metadata/catalogs', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	const transcribe = async () => ({ text: 'Synthetic dictation' });
	for (const raw of ['not json', 'null', JSON.stringify({ ...proposal(), modality_id: 999 }), JSON.stringify({ ...proposal(), examinations: [{ exam_type_id: 999, exam_details: '' }] }), JSON.stringify({ ...proposal(), patient_fullname: '\u0639\u0644\u06cc' }), JSON.stringify({ ...proposal(), examinations: [{ exam_type_id: 1, exam_details: '\u0686\u067e' }] })])
		await assert.rejects(extractFreeReportDetails(db, study.id, attending, { transcribe, generate: async () => raw }));
	await assert.rejects(extractFreeReportDetails(db, study.id, attending, { transcribe, generate: async () => { throw new Error('PRIVATE_PROVIDER_BODY'); } }), (error) => error.status === 502 && !error.message.includes('PRIVATE_'));
	await assert.rejects(extractFreeReportDetails(db, study.id, attending, { transcribe, generate: async () => {
		db.prepare("UPDATE studies SET description='Edited concurrently' WHERE id=?").run(study.id);
		return JSON.stringify(proposal());
	} }), { status: 409 });
	assert.equal(db.prepare('SELECT count(*) n FROM exam_types').get().n, 1);
	assert.equal(getFreeReport(db, study.id, attending).patient_fullname, study.patient_fullname);
});

test('details extraction uses its independent text model and effort captured before transcription', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	const selection = { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'max' };
	setReportGenerationSettings(db, { mode: 'direct_audio', extractionSettings: selection });
	let calls = 0;
	await extractFreeReportDetails(db, study.id, attending, {
		transcribe: async () => {
			setReportGenerationSettings(db, { mode: 'transcribe_then_generate' });
			return { text: 'Synthetic dictation' };
		},
		generate: async (prompt, effort, settings) => {
			assert.match(prompt, /Synthetic dictation/);
			assert.equal(effort, 'max');
			assert.deepEqual(settings, selection);
			calls++;
			return JSON.stringify(proposal());
		}
	});
	assert.equal(calls, 1);
});

test('extracted examination placeholders are cleaned in review and cannot be saved as new catalog entries', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	const value = { ...proposal(), examinations: [
		{ exam_type_id: 1, exam_details: 'unspecified' },
		{ exam_type_id: null, code: 'SPINE_UNSPEC_UNSPECIFIC', name: 'Spine without contrast (contrast unspecified)', exam_details: 'right; laterality not specified' }
	] };
	const transcribe = async () => ({ text: 'Synthetic patient. Brain MRI and right spine MRI.' });
	const result = await extractFreeReportDetails(db, study.id, attending, { transcribe, generate: async () => JSON.stringify(value) });
	assert.deepEqual(result.proposal.examinations, [
		{ exam_type_id: 1, exam_details: '' },
		{ exam_type_id: null, code: 'SPINE', name: 'Spine without contrast', exam_details: 'right' }
	]);
	assert.equal(db.prepare('SELECT count(*) n FROM exam_types').get().n, 1);
	const invalid = { ...value, examinations: [{ exam_type_id: null, code: 'UNSPEC', name: 'unspecific', exam_details: '' }] };
	await assert.rejects(extractFreeReportDetails(db, study.id, attending, { transcribe, generate: async () => JSON.stringify(invalid) }), (error) => error.status === 502 && /not an unspecified placeholder/.test(error.message));
	assert.throws(() => saveFreeReportDetails(db, study.id, attending, { ...result, proposal: invalid }), /not an unspecified placeholder/);
	const saved = saveFreeReportDetails(db, study.id, attending, { ...result, proposal: value });
	assert.deepEqual(saved.recordings[0].exam_types.map(({ code, name, exam_details }) => [code, name, exam_details]), [
		['BRAIN', 'Brain', ''], ['SPINE', 'Spine without contrast', 'right']
	]);
	assert.equal(db.prepare('SELECT count(*) n FROM exam_types').get().n, 2);
});

test('confirmation rejects pending/stale audio, processing/signature locks and rolls back partially created body parts', async (t) => {
	const { db, attached, work } = fixture(t);
	const study = await attached();
	const input = { snapshot: freeReportSnapshot(study), proposal: proposal() };
	queueFreeReportVoice(db, voice(43, 42), 0);
	assert.throws(() => saveFreeReportDetails(db, study.id, attending, input), /still queued/);
	await work();
	assert.throws(() => saveFreeReportDetails(db, study.id, attending, input), { status: 409 });
	input.snapshot = freeReportSnapshot(getFreeReport(db, study.id, attending));
	input.proposal.examinations.push({ exam_type_id: null, code: 'SPINE', name: 'Different Body Part', exam_details: '' });
	assert.throws(() => saveFreeReportDetails(db, study.id, attending, input), { status: 409 });
	assert.equal(db.prepare('SELECT count(*) n FROM exam_types').get().n, 1);
	assert.equal(getFreeReport(db, study.id, attending).patient_fullname, study.patient_fullname);
	db.exec(`UPDATE study_recordings SET processing=1,processing_started_at=${Math.floor(Date.now() / 1000)}`);
	assert.throws(() => saveFreeReportDetails(db, study.id, attending, input), /being processed/);
});

test('review snapshots detect same-path report edits and confirmation accepts multiline study details', async (t) => {
	const { db, attached, directory } = fixture(t);
	const study = await attached();
	const path = join(directory, 'report.md');
	writeFileSync(path, 'First draft');
	db.prepare('UPDATE study_recordings SET text_report_path=? WHERE study_id=?').run(path, study.id);
	const input = { snapshot: freeReportSnapshot(getFreeReport(db, study.id, attending)), proposal: { ...proposal(), description: 'First line\nSecond line' } };
	writeFileSync(path, 'Newer draft');
	assert.throws(() => saveFreeReportDetails(db, study.id, attending, input), { status: 409 });
	input.snapshot = freeReportSnapshot(getFreeReport(db, study.id, attending));
	assert.equal(saveFreeReportDetails(db, study.id, attending, input).description, 'First line\nSecond line');
});

test('private reports use attending and owner/admin printing confirmation without resident signing or typist access', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	const rid = study.recordings[0].id;
	assert.throws(() => configureRecording(db, study.id, rid, { corresponding_resident_id: 2 }), /attending-only/);
	configureRecording(db, study.id, rid, { modality_id: 1, examinations: [{ exam_type_id: 1 }], corresponding_resident_id: null });
	db.prepare("UPDATE study_recordings SET text_report_path='synthetic-report.md' WHERE id=?").run(rid);
	assert.throws(() => signRecording(db, study.id, rid, admin, 'resident', true), { status: 403 });
	assert.throws(() => signRecording(db, study.id, rid, attending, 'typist', true), /Attending must sign/);
	assert.throws(() => signRecording(db, study.id, rid, { id: 5, role: 'typist' }, 'typist', true), { status: 404 });
	assert.throws(() => signRecording(db, study.id, rid, { id: 4, role: 'attending' }, 'attending', true), { status: 404 });
	const signed = signRecording(db, study.id, rid, attending, 'attending', true);
	assert.equal(signed.attending_checked, 1);
	assert.equal(signed.resident_checked, 0);
	assert.equal(listFreeReports(db, attending, new URLSearchParams('status=signed')).total, 0);
	const printed = signRecording(db, study.id, rid, attending, 'typist', true);
	assert.equal(printed.typist_checked, 1);
	assert.equal(printed.typist_signed_by_user_id, attending.id);
	const row = listFreeReports(db, attending, new URLSearchParams('status=signed')).rows[0];
	assert.equal(row.attending_checked_count, 1);
	assert.equal(row.typist_checked_count, 1);
	assert.match(row.source_description, /Brain/);
	assert.equal(listFreeReports(db, attending, new URLSearchParams('status=unsigned')).total, 0);
	assert.throws(() => queueFreeReportVoice(db, voice(43, 42), 0), /Unsign/);
	await assert.rejects(deleteStudy(db, study.id), /Unsign/);
	assert.throws(() => requestTelegramVoiceDeletion(db, { ...voice(50, 42), voice: undefined, text: '/delete' }), /Unsign/);
	assert.equal(signRecording(db, study.id, rid, admin, 'attending', false).attending_checked, 0);
	assert.equal(getFreeReport(db, study.id, attending).recordings[0].typist_checked, 0);
});

test('shared free-study editing preserves ownership, first-voice time, recording configuration and privacy', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	const saved = updateFreeReportStudy(db, study.id, attending, { patient_fullname: 'Updated Patient', study_key: 'private-key' });
	assert.equal(saved.patient_fullname, 'Updated Patient');
	assert.equal(saved.study_key, 'private-key');
	assert.equal(saved.free_report_created_at, firstDate);
	assert.equal(saved.exam_time, study.exam_time);
	assert.deepEqual(saved.recordings, study.recordings);
	for (const input of [{ exam_time: '01:00:00' }, { exam_date_jalali: '1405-08-29' }, { corresponding_attending_id: 4 }, { corresponding_resident_id: 2 }, { modality_id: 1 }])
		assert.throws(() => updateFreeReportStudy(db, study.id, attending, input), /cannot change/);
	assert.throws(() => updateFreeReportStudy(db, study.id, { id: 4, role: 'attending' }, { patient_fullname: 'Other' }), { status: 404 });
	assert.throws(() => updateFreeReportStudy(db, study.id, attending, { patient_fullname: '\u0639\u0644\u06cc' }), /English/);
	db.prepare('UPDATE study_recordings SET attending_checked=1 WHERE study_id=?').run(study.id);
	assert.throws(() => updateFreeReportStudy(db, study.id, admin, { patient_fullname: 'Locked' }), /Unsign/);
});

test('free-report list pagination, sorting and attention status keep the owner boundary', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	queueFreeReportVoice(db, voice(42, null, 400), 0);
	db.prepare("UPDATE studies SET needs_attention=1,attention_note='More history needed' WHERE id=?").run(study.id);
	const result = listFreeReports(db, attending, new URLSearchParams('rowcount=10&orderedby=s.patient_fullname&orderdir=ASC&status=attention'));
	assert.deepEqual(result.rows.map(({ id }) => id), [study.id]);
	assert.equal(result.rows[0].attention_note, 'More history needed');
	assert.equal(result.paging.rowcount, 10);
	assert.equal(result.paging.orderedby, 's.patient_fullname');
	assert.equal(listFreeReports(db, attending, new URLSearchParams('page=2&rowcount=10')).rows.length, 0);
	for (const query of ['rowcount=999', 'status=invalid', 'page=0'])
		assert.throws(() => listFreeReports(db, attending, new URLSearchParams(query)), { status: 400 });
});

test('standalone recordings run the existing transcription/report pipeline with templates and no resident', async (t) => {
	const { db, attached, directory } = fixture(t);
	const study = await attached();
	const rid = study.recordings[0].id;
	configureRecording(db, study.id, rid, { modality_id: 1, examinations: [{ exam_type_id: 1 }] });
	const transcript = await transcribeRecording(db, study.id, rid, async (recording) => {
		assert.equal(recording.audio_parts.length, 1);
		assert.equal(recording.corresponding_resident_id, null);
		return 'Synthetic transcript';
	});
	assert.equal(transcript.text, 'Synthetic transcript');
	const report = await processRecording(db, study.id, rid, async (recording, template) => {
		assert.equal(recording.is_free_report, 1);
		assert.equal(recording.corresponding_attending_id, attending.id);
		assert.match(template, /Normal structures/);
		return 'Synthetic report';
	}, directory);
	assert.equal(readFileSync(report.path, 'utf8'), 'Synthetic report');
	assert.equal(getFreeReport(db, study.id, attending).recordings[0].processing, 0);
	assert.equal(signRecording(db, study.id, rid, attending, 'attending', true).attending_checked, 1);
});

test('private /delete removes only the selected audio, clears unsigned report, retries cleanup across private chats and prevents replay', async (t) => {
	const { db, attached, work } = fixture(t);
	const study = await attached();
	queueFreeReportVoice(db, voice(43, 42), 0); await work();
	db.prepare("UPDATE study_recordings SET text_report_path='synthetic-absent-report.md' WHERE study_id=?").run(study.id);
	requestTelegramVoiceDeletion(db, { ...voice(50, 43), voice: undefined, text: '/delete' });
	const updated = getFreeReport(db, study.id, attending);
	assert.equal(updated.recordings[0].audio_parts.length, 1);
	assert.equal(updated.recordings[0].text_report_path, null);
	assert.equal(updated.free_report_created_at, firstDate);
	assert.equal(await processTelegramVoiceDeletion(db, { chatId: null, remove: async (_id, chat) => assert.equal(chat, '300'), refresh: async () => assert.fail('Free reports must not publish group updates') }), true);
	assert.deepEqual(queueFreeReportVoice(db, voice(43, 42), 0), { studyId: null, duplicate: true });
});

test('fresh and migrated schemas retain ordinary studies and free origins across idempotent initialization and deletion', (t) => {
	const legacy = schema.replace(/,\r?\n\s*is_free_report INTEGER[^\n]+\r?\n\s*free_report_owner_id INTEGER[^\n]+\r?\n\s*free_report_created_at INTEGER/, '')
		.replace(/CREATE TABLE IF NOT EXISTS free_report_origins \([\s\S]*?\n\);/, '');
	const { db } = fixture(t, legacy);
	initializeSchema(db, schema);
	initializeSchema(db, schema);
	assert.equal(db.prepare('SELECT is_free_report FROM studies WHERE id=1').get().is_free_report, 0);
	assert.equal(db.prepare('SELECT text FROM report_templates').get().text, 'Normal structures.');
	const { studyId } = queueFreeReportVoice(db, voice(), 0);
	initializeSchema(db, schema);
	db.prepare('DELETE FROM studies WHERE id=?').run(studyId);
	assert.equal(db.prepare('SELECT study_id FROM free_report_origins').get().study_id, null);
	assert.deepEqual(db.pragma('foreign_key_check'), []);
});

async function importWithDb(t, relative, db) {
	const key = `freeReportTest_${randomUUID()}`;
	globalThis[key] = db;
	t.after(() => { delete globalThis[key]; });
	const url = new URL(relative, import.meta.url);
	const source = readFileSync(url, 'utf8').replace(/from (['"])([^'"]+)\1/g, (_match, _quote, specifier) => {
		const target = specifier === '$lib/server/db'
			? `data:text/javascript,${encodeURIComponent(`export function getDb(){return globalThis[${JSON.stringify(key)}];}`)}`
			: specifier.startsWith('$lib/') ? new URL(`../src/lib/${specifier.slice(5)}`, import.meta.url).href
				: specifier.startsWith('.') ? new URL(specifier, url).href : import.meta.resolve(specifier);
		return `from ${JSON.stringify(target)}`;
	});
	return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

test('ordinary worklist omits free reports; direct recording/report/audio APIs deny guessed IDs and publication is blocked', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	const api = await importWithDb(t, '../src/lib/server/recording-http.js', db);
	const list = await importWithDb(t, '../src/routes/api/studies/+server.js', db);
	const event = { locals: { user: { id: 4, role: 'attending' } }, params: { id: String(study.id), recordingId: String(study.recordings[0].id) }, request: new Request('http://localhost/audio') };
	for (const action of [api.list, api.audio, api.readReport]) assert.equal((await action(event)).status, 404);
	event.locals.user = attending;
	assert.equal((await api.list(event)).status, 200);
	assert.equal((await api.audio(event)).status, 200);
	const response = await list.GET({ locals: { user: admin }, url: new URL('http://localhost/api/studies') });
	assert.equal(response.status, 200);
	const result = await response.json();
	assert.equal(JSON.stringify(result).includes('FREE-'), false);
	assert.equal(getStudyStatistics(db, admin, new URLSearchParams('date_range=custom&date_from=1405-08-28&date_to=1405-08-28')).totals.total, 1);
	assert.throws(() => saveStudyFavorite(db, attending.id, study.id, []), { status: 404 });
	db.prepare("UPDATE study_recordings SET text_report_path='synthetic-private-report.md' WHERE study_id=?").run(study.id);
	const search = await searchPathologyReports(db, admin, new URLSearchParams('q=synthetic'), { readReport: async () => assert.fail('Private report must never be scanned') });
	assert.equal(search.scanned, 0);
	await assert.rejects(sendStudyMessage(study), /Free reports/);
	assert.equal(await syncStudyMessage(study), false);
});

test('dedicated review API/page authorize access and return explicit validation errors without mutations', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	const api = await importWithDb(t, '../src/routes/api/free-reports/[id]/+server.js', db);
	const page = await importWithDb(t, '../src/routes/free-reports/+page.server.js', db);
	const event = (user = attending, body = '{') => ({ locals: { user }, params: { id: String(study.id) }, request: new Request('http://localhost/api/free-reports', { method: 'PATCH', body }), url: new URL('http://localhost/free-reports') });
	for (const [user, status] of [[null, 401], [{ id: 2, role: 'resident' }, 403], [{ id: 4, role: 'attending' }, 404]]) {
		assert.equal((await api.GET(event(user))).status, status);
		assert.equal((await api.PATCH(event(user))).status, status);
	}
	const response = await api.GET(event());
	assert.equal(response.status, 200);
	assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
	const { snapshot } = await response.json();
	assert.equal((await api.PATCH(event())).status, 400);
	assert.equal((await api.PATCH(event(attending, JSON.stringify({ snapshot, proposal: null })))).status, 400);
	assert.equal((await api.PATCH(event(attending, JSON.stringify({ snapshot, proposal: proposal() })))).status, 200);
	assert.throws(() => page.load(event(null)), { status: 302 });
	assert.throws(() => page.load(event({ id: 2, role: 'resident' })), { status: 403 });
	assert.throws(() => page.load({ ...event(), url: new URL('http://localhost/free-reports?page=invalid') }), { status: 400 });
	assert.deepEqual(page.load(event()).rows.map((row) => row.id), [study.id]);
});

test('shared study PATCH accepts confirmed free-report form data without publishing or changing fixed fields', async (t) => {
	const { db, attached } = fixture(t);
	const study = await attached();
	const saved = saveFreeReportDetails(db, study.id, attending, { snapshot: freeReportSnapshot(study), proposal: proposal() });
	const api = await importWithDb(t, '../src/routes/api/studies/[id]/+server.js', db);
	t.mock.method(globalThis, 'fetch', () => assert.fail('Private metadata edits must not publish to Telegram'));
	const form = {
		exam_date_jalali: saved.exam_date_jalali, exam_time: saved.exam_time,
		modality_id: saved.modality_id, corresponding_attending_id: saved.corresponding_attending_id,
		patient_code: saved.patient_code, patient_fullname: 'Updated Patient', study_key: '',
		patient_age: null, patient_age_unit: 'Y', patient_gender: 'unknown', dicom_url: null, description: null
	};
	const call = (user, body = form) => api.PATCH({ locals: { user }, params: { id: String(study.id) }, request: { json: async () => body } });
	for (const user of [{ id: 2, role: 'resident' }, { id: 4, role: 'attending' }]) assert.equal((await call(user)).status, 404);
	assert.equal((await call({ id: 5, role: 'typist' })).status, 403);
	for (const user of [attending, admin]) {
		const response = await call(user);
		assert.equal(response.status, 200);
		const updated = await response.json();
		assert.equal(updated.patient_fullname, 'Updated Patient');
		assert.equal(updated.free_report_created_at, firstDate);
		assert.deepEqual(updated.recordings, saved.recordings);
	}
	assert.equal((await call(attending, { ...form, corresponding_attending_id: 4 })).status, 400);
	db.prepare('UPDATE study_recordings SET processing=1 WHERE study_id=?').run(study.id);
	assert.equal((await call(attending)).status, 409);
});
