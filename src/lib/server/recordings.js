import { isResidentAttendingDelegate } from '../signature-permissions.js';
import { getAttendingDelegateIds } from './attending-delegates.js';
import { recordingExaminations } from '../recording-examinations.js';
import { assertStudyActive } from './study-state.js';
import { assertStudyAccess } from './study-access.js';

export function recordingError(message, status = 400) {
	return Object.assign(new Error(message), { status });
}

function clearExpiredProcessing(db) {
	db.prepare(
		'UPDATE study_recordings SET processing = 0 WHERE processing = 1 AND processing_started_at < ?'
	).run(Math.floor(Date.now() / 1000) - 600);
}

export function listRecordings(db, studyId) {
	clearExpiredProcessing(db);
	const recordings = db
		.prepare(
			`SELECT r.*, s.disabled AS study_disabled, m.code AS modality_code, m.name AS modality_name,
		e.code AS exam_type_code, e.name AS exam_type_name,
		resident.full_name AS resident_fullname, sender.full_name AS sender_fullname,
		resident_signer.full_name AS resident_signer_fullname, attending_signer.full_name AS attending_signer_fullname,
		typist_signer.full_name AS typist_signer_fullname,
		(r.source = 'telegram' AND r.sender_role = 'resident' AND sender.id IS NOT NULL) AS resident_assignment_locked
		FROM study_recordings r JOIN studies s ON s.id = r.study_id LEFT JOIN modalities m ON m.id = r.modality_id
		LEFT JOIN exam_types e ON e.id = r.exam_type_id
		LEFT JOIN users resident ON resident.id = r.corresponding_resident_id
		LEFT JOIN users sender ON sender.id = r.sender_user_id
		LEFT JOIN users resident_signer ON resident_signer.id = r.resident_signed_by_user_id
		LEFT JOIN users attending_signer ON attending_signer.id = r.attending_signed_by_user_id
		LEFT JOIN users typist_signer ON typist_signer.id = r.typist_signed_by_user_id
		WHERE r.study_id = ? ORDER BY r.id`
		)
		.all(studyId);
	const parts = db.prepare(`SELECT p.*, u.full_name AS sender_fullname
		FROM recording_audio_parts p JOIN study_recordings r ON r.id = p.recording_id
		LEFT JOIN users u ON u.id = p.sender_user_id WHERE r.study_id = ?
		ORDER BY p.telegram_voice_job_id, p.id`).all(studyId);
	const examinations = db.prepare(`SELECT x.recording_id, x.exam_details, e.id, e.code, e.name
		FROM recording_examinations x JOIN exam_types e ON e.id = x.exam_type_id
		JOIN study_recordings r ON r.id = x.recording_id WHERE r.study_id = ?
		ORDER BY x.recording_id, x.position`).all(studyId);
	return recordings.map((recording) => {
		const selected = examinations.filter((exam) => exam.recording_id === recording.id)
			.map(({ id, code, name, exam_details }) => ({ id, code, name, exam_details }));
		const examTypes = selected.length ? selected : recordingExaminations(recording);
		return { ...recording, exam_types: examTypes, exam_type_ids: examTypes.map((exam) => exam.id), audio_parts: [
			...(recording.audio_report_path ? [{ id: 0, audio_report_path: recording.audio_report_path, sender_fullname: recording.sender_fullname }] : []),
			...parts.filter((part) => part.recording_id === recording.id)
		] };
	});
}

export function getRecording(db, studyId, recordingId) {
	return listRecordings(db, studyId).find((recording) => recording.id === recordingId);
}

export function appendRecording(
	db,
	studyId,
	audioPath,
	{ telegramVoiceJobId = null, senderUserId = null, source = 'browser' } = {}
) {
	assertStudyActive(db, studyId);
	if (telegramVoiceJobId !== null) {
		const existing = db
			.prepare('SELECT id FROM study_recordings WHERE telegram_voice_job_id = ?')
			.get(telegramVoiceJobId);
		if (existing) return getRecording(db, studyId, existing.id);
	}
	if (!['browser', 'telegram', 'legacy'].includes(source))
		throw recordingError('Invalid recording source');
	const sender =
		senderUserId === null
			? null
			: db.prepare('SELECT id, role FROM users WHERE id = ?').get(senderUserId);
	if (
		(senderUserId !== null && !sender) ||
		(source === 'telegram' && !['resident', 'attending'].includes(sender?.role))
	)
		throw recordingError('Recording sender is no longer available.', 409);
	const result = db
		.prepare(
			'INSERT INTO study_recordings (study_id, audio_report_path, telegram_voice_job_id, sender_user_id, sender_role, source, corresponding_resident_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
		)
		.run(
			studyId,
			audioPath,
			telegramVoiceJobId,
			sender?.id ?? null,
			sender?.role ?? null,
			source,
			sender?.role === 'resident' ? sender.id : null
		);
	return getRecording(db, studyId, Number(result.lastInsertRowid));
}

export function assertRecordingMutable(recording) {
	if (!recording) throw recordingError('Recording not found', 404);
	if (recording.study_disabled) throw recordingError('This study is disabled.', 409);
	if (recording.processing)
		throw recordingError('Recording is being processed. Try again later.', 409);
	if (recording.resident_checked || recording.attending_checked || recording.typist_checked)
		throw recordingError('Unsign this report before changing it.', 409);
}

export function assertCanAppendRecordingAudio(db, studyId, recording, user) {
	assertStudyActive(db, studyId);
	assertStudyAccess(db.prepare('SELECT is_free_report, free_report_owner_id FROM studies WHERE id = ?').get(studyId), user);
	assertRecordingMutable(recording);
	const attendingId = db.prepare('SELECT corresponding_attending_id FROM studies WHERE id = ?').get(studyId)?.corresponding_attending_id;
	if (!['resident', 'attending'].includes(user?.role) ||
		![recording.sender_user_id, recording.corresponding_resident_id, attendingId].includes(user.id))
		throw recordingError('Only the original sender, assigned resident or study attending may append audio.', 403);
}

export function appendRecordingAudio(db, studyId, recordingId, audioPath, telegramVoiceJobId, user) {
	return db.transaction(() => {
		const existing = db.prepare('SELECT recording_id FROM recording_audio_parts WHERE telegram_voice_job_id = ?').get(telegramVoiceJobId);
		if (existing) {
			if (existing.recording_id !== recordingId) throw recordingError('Voice already attached elsewhere.', 409);
			return getRecording(db, studyId, recordingId);
		}
		const recording = getRecording(db, studyId, recordingId);
		assertCanAppendRecordingAudio(db, studyId, recording, user);
		db.prepare('INSERT INTO recording_audio_parts(recording_id,audio_report_path,telegram_voice_job_id,sender_user_id) VALUES(?,?,?,?)')
			.run(recordingId, audioPath, telegramVoiceJobId, user.id);
		return getRecording(db, studyId, recordingId);
	})();
}

export function configureRecording(db, studyId, recordingId, input) {
	const current = getRecording(db, studyId, recordingId);
	assertRecordingMutable(current);
	const output = {};
	for (const [field, table] of [
		['modality_id', 'modalities']
	]) {
		const value = field in input ? input[field] : current[field];
		output[field] = value == null || value === '' ? null : Number(value);
		if (
			output[field] !== null &&
			(!Number.isSafeInteger(output[field]) ||
				!db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(output[field]))
		)
			throw recordingError(`Select a valid ${field.replace('_id', '')}`);
	}
	function normalizeDetails(value) {
		if (typeof value !== 'string' || value.trim().length > 200)
			throw recordingError('Invalid examination details');
		return value.trim();
	}
	const sharedDetails = normalizeDetails('exam_details' in input ? input.exam_details : current.exam_details);
	const currentExaminations = recordingExaminations(current).map((exam) => ({ exam_type_id: exam.id, exam_details: exam.exam_details }));
	let examinations = currentExaminations;
	if ('examinations' in input) {
		if (['exam_type_ids', 'exam_type_id', 'exam_details'].some((field) => field in input))
			throw recordingError('Conflicting examination selections.');
		if (!Array.isArray(input.examinations)) throw recordingError('Select valid examinations.');
		examinations = input.examinations.map((exam) => {
			if (!exam || typeof exam !== 'object' || Array.isArray(exam)) throw recordingError('Select valid examinations.');
			return { exam_type_id: exam.exam_type_id, exam_details: normalizeDetails(exam.exam_details === undefined ? '' : exam.exam_details) };
		});
	} else {
		let examIds = current.exam_type_ids;
		if ('exam_type_ids' in input) {
			if (!Array.isArray(input.exam_type_ids) || input.exam_type_ids.some((id) => !Number.isSafeInteger(id) || id <= 0) || new Set(input.exam_type_ids).size !== input.exam_type_ids.length)
				throw recordingError('Select valid, distinct examinations.');
			examIds = input.exam_type_ids;
			if ('exam_type_id' in input && (input.exam_type_id == null ? null : Number(input.exam_type_id)) !== (examIds[0] ?? null))
				throw recordingError('Conflicting examination selections.');
		} else if ('exam_type_id' in input) {
			const value = input.exam_type_id;
			examIds = value == null || value === '' ? [] : [Number(value)];
		}
		if ('exam_type_ids' in input || 'exam_type_id' in input)
			examinations = examIds.map((id) => ({ exam_type_id: id, exam_details: currentExaminations.find((exam) => exam.exam_type_id === id)?.exam_details ?? sharedDetails }));
		if ('exam_details' in input) examinations = examinations.map((exam) => ({ ...exam, exam_details: sharedDetails }));
	}
	for (const exam of examinations)
		if (!Number.isSafeInteger(exam.exam_type_id) || exam.exam_type_id <= 0 || !db.prepare('SELECT id FROM exam_types WHERE id = ?').get(exam.exam_type_id))
			throw recordingError('Select a valid exam_type');
	output.exam_type_id = examinations[0]?.exam_type_id ?? null;
	output.exam_details = examinations[0]?.exam_details ?? ('examinations' in input ? '' : sharedDetails);
	const examinationsChanged = JSON.stringify(examinations) !== JSON.stringify(currentExaminations);
	const resident =
		'corresponding_resident_id' in input
			? input.corresponding_resident_id
			: current.corresponding_resident_id;
	output.corresponding_resident_id = resident == null || resident === '' ? null : Number(resident);
	if (output.corresponding_resident_id !== null && db.prepare('SELECT is_free_report FROM studies WHERE id = ?').get(studyId)?.is_free_report)
		throw recordingError('Free reports use attending-only signing; do not assign a resident.');
	if (
		current.resident_assignment_locked &&
		output.corresponding_resident_id !== current.sender_user_id
	)
		throw recordingError('Telegram resident recordings must remain assigned to their sender.', 403);
	if (
		output.corresponding_resident_id !== null &&
		(!Number.isSafeInteger(output.corresponding_resident_id) ||
			!db
				.prepare("SELECT id FROM users WHERE id = ? AND role = 'resident'")
				.get(output.corresponding_resident_id))
	)
		throw recordingError('Select a valid resident');
	const changed = examinationsChanged || Object.keys(output).some((field) => output[field] !== current[field]);
	if (changed) db.transaction(() => {
		db.prepare(
			`UPDATE study_recordings SET modality_id = @modality_id, exam_type_id = @exam_type_id,
		exam_details = @exam_details, corresponding_resident_id = @corresponding_resident_id,
		text_report_path = NULL, resident_checked = 0, attending_checked = 0, typist_checked = 0,
		resident_signed_by_user_id = NULL, attending_signed_by_user_id = NULL, typist_signed_by_user_id = NULL,
		resident_signed_at = NULL, attending_signed_at = NULL, typist_signed_at = NULL WHERE id = @id`
		).run({ ...output, id: recordingId });
		db.prepare('DELETE FROM recording_examinations WHERE recording_id = ?').run(recordingId);
		const insert = db.prepare('INSERT INTO recording_examinations(recording_id, exam_type_id, position, exam_details) VALUES(?, ?, ?, ?)');
		examinations.forEach((exam, position) => insert.run(recordingId, exam.exam_type_id, position, exam.exam_details));
	})();
	return getRecording(db, studyId, recordingId);
}

export function assertRecordingReviewers(db, studyId, recording) {
	const study = db.prepare('SELECT corresponding_attending_id, is_free_report FROM studies WHERE id = ?').get(studyId);
	if (
		!study?.is_free_report && (!recording.corresponding_resident_id ||
		!db
			.prepare("SELECT id FROM users WHERE id = ? AND role = 'resident'")
			.get(recording.corresponding_resident_id))
	)
		throw recordingError(
			'Select and save a resident for this recording before generating or saving a report.'
		);
	if (
		!study?.corresponding_attending_id ||
		!db
			.prepare("SELECT id FROM users WHERE id = ? AND role = 'attending'")
			.get(study.corresponding_attending_id)
	)
		throw recordingError('Select and save the corresponding attending for this study.');
}

export function signRecording(db, studyId, recordingId, user, role, checked) {
	assertStudyActive(db, studyId);
	const recording = getRecording(db, studyId, recordingId);
	if (!recording) throw recordingError('Recording not found', 404);
	if (recording.processing) throw recordingError('Recording is being processed.', 409);
	if (!['resident', 'attending', 'typist'].includes(role) || typeof checked !== 'boolean')
		throw recordingError('Invalid signature payload');
	const study = db.prepare('SELECT * FROM studies WHERE id = ?').get(studyId);
	assertStudyAccess(study, user);
	if (study.is_free_report && role === 'resident') throw recordingError('Free reports do not use resident signatures.', 403);
	const admin = user.role === 'admin';
	const attending = user.role === 'attending' && user.id === study.corresponding_attending_id;
	const resident = user.role === 'resident' && user.id === recording.corresponding_resident_id;
	const delegatedAttending = role === 'attending' && resident && isResidentAttendingDelegate(
		{ ...db.prepare('SELECT id, role FROM users WHERE id = ?').get(user.id), attending_delegate_ids: getAttendingDelegateIds(db, user.id) },
		recording,
		study
	);
	const authorized =
		role === 'typist'
			? admin || attending || resident || user.role === 'typist'
			: admin || attending || delegatedAttending || (role === 'resident' && resident);
	if (!authorized)
		throw recordingError(
			role === 'typist'
				? 'Only a typist, assigned resident, corresponding study attending or administrator may confirm printing.'
				: 'Only the assigned resident, corresponding study attending or administrator may sign.',
			403
		);
	if (checked) assertRecordingReviewers(db, studyId, recording);
	if (checked && !recording.text_report_path)
		throw recordingError('Generate or save a report before signing.', 409);
	if (role === 'resident' && !checked && recording.attending_checked && !admin)
		throw recordingError('Cannot unsign resident after attending has signed.', 409);
	if (role === 'attending' && checked && !study.is_free_report && !recording.resident_checked)
		throw recordingError('Resident must sign first.', 409);
	if (role === 'typist' && checked && ((!study.is_free_report && !recording.resident_checked) || !recording.attending_checked))
		throw recordingError(study.is_free_report ? 'Attending must sign before typist confirmation.' : 'Resident and attending must sign before typist confirmation.', 409);
	if (checked && recording[`${role}_checked`]) return recording;
	if (role === 'resident' && !checked && admin)
		db.prepare(
			'UPDATE study_recordings SET resident_checked = 0, attending_checked = 0, typist_checked = 0, resident_signed_by_user_id = NULL, attending_signed_by_user_id = NULL, typist_signed_by_user_id = NULL, resident_signed_at = NULL, attending_signed_at = NULL, typist_signed_at = NULL WHERE id = ?'
		).run(recordingId);
	else
		db.prepare(
			`UPDATE study_recordings SET ${role}_checked = ?, ${role}_signed_by_user_id = ?, ${role}_signed_at = CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END${role !== 'typist' && !checked ? ', typist_checked = 0, typist_signed_by_user_id = NULL, typist_signed_at = NULL' : ''} WHERE id = ?`
		).run(checked ? 1 : 0, checked ? user.id : null, checked ? 1 : 0, recordingId);
	return getRecording(db, studyId, recordingId);
}
