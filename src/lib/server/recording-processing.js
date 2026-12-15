import { existsSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
	getRecording,
	assertRecordingMutable,
	assertRecordingReviewers,
	recordingError
} from './recordings.js';
import { getStudyDetail } from './studies.js';
import { assertStudyActive } from './study-state.js';
import { generateRecordingReport, generateDirectAudioReport, transcribeRecordingAudio } from './recording-generation.js';
import { recordingTemplate } from './recording-templates.js';
import { getTranscriptionSettings } from './transcription-settings.js';
import { getAttendingReportPreferences } from './report-preferences.js';
import { getReportGenerationSettings } from './report-generation-settings.js';
import { getGptAudioSettings } from './gpt-audio-settings.js';
import { isAudioModel } from '../audio-models.js';
import { withRecordingAudio } from './storage-audio.js';
import { taskTextSettings, PROVIDER_API_KEYS } from '../text-models.js';
import { requireTextProvider } from './text-generation.js';

export function saveRecordingReport(db, recordingId, text, directory = 'uploads/reports') {
	const recording = db.prepare('SELECT study_id FROM study_recordings WHERE id = ?').get(recordingId);
	if (!recording) throw recordingError('Recording no longer exists', 404);
	assertStudyActive(db, recording.study_id);
	mkdirSync(directory, { recursive: true });
	const path = join(directory, `recording_${recordingId}_${randomUUID()}.txt`);
	const temporary = `${path}.tmp`;
	try {
		writeFileSync(temporary, text, 'utf8');
		renameSync(temporary, path);
		const result = db
			.prepare(
				'UPDATE study_recordings SET text_report_path = ?, resident_checked = 0, attending_checked = 0, typist_checked = 0, resident_signed_by_user_id = NULL, attending_signed_by_user_id = NULL, typist_signed_by_user_id = NULL, resident_signed_at = NULL, attending_signed_at = NULL, typist_signed_at = NULL WHERE id = ?'
			)
			.run(path, recordingId);
		if (!result.changes) throw recordingError('Recording no longer exists', 404);
	} catch (error) {
		if (existsSync(temporary)) unlinkSync(temporary);
		if (existsSync(path)) unlinkSync(path);
		throw error;
	}
	return path;
}

export async function processRecording(
	db,
	studyId,
	recordingId,
	generate = generateRecordingReport,
	directory = 'uploads/reports'
) {
	const recording = getRecording(db, studyId, recordingId);
	assertRecordingMutable(recording);
	assertRecordingReviewers(db, studyId, recording);
	if (!recording.modality_id || !recording.exam_type_id)
		throw recordingError(
			'Select and save modality and examination (body part/contrast) before Transcribe & Generate.'
		);
	if (!recording.audio_parts.length || recording.audio_parts.some((part) => !existsSync(part.audio_report_path) && !db.prepare('SELECT 1 FROM storage_audio WHERE path = ?').get(part.audio_report_path)))
		throw recordingError('Audio file not found on server', 404);
	const template = recordingTemplate(db, recording);
	const study = getStudyDetail(db, studyId);
	let transcriptionSettings;
	let reportingSettings;
	let gptAudioSettings;
	let reportEnglishVariant;
	let runGeneration = generate;
	if (generate === generateRecordingReport) {
		reportingSettings = getReportGenerationSettings(db);
		reportEnglishVariant = getAttendingReportPreferences(db, study.corresponding_attending_id).english_variant;
		const direct = reportingSettings.mode === 'direct_audio';
		if (direct && reportingSettings.provider === 'openai' && !process.env.OPENAI_API_KEY)
			throw recordingError('Set OPENAI_API_KEY to enable report generation.', 501);
		if (direct) {
			runGeneration = generateDirectAudioReport;
		} else {
			requireTextProvider(taskTextSettings(reportingSettings));
			transcriptionSettings = getTranscriptionSettings(db);
			const transcriptionKey = PROVIDER_API_KEYS[transcriptionSettings.provider];
			if (!process.env[transcriptionKey]?.trim())
				throw recordingError(`Set ${transcriptionKey} to enable transcription.`, 501);
		}
		if ((direct ? reportingSettings : transcriptionSettings).provider === 'gemini' && !process.env.GEMINI_API_KEY)
			throw recordingError('Set GEMINI_API_KEY to use Gemini audio models.', 501);
		if (direct || isAudioModel(transcriptionSettings)) gptAudioSettings = getGptAudioSettings(db);
	}
	return withRecordingLease(db, recordingId, async (assertLease) => {
		const text = await withRecordingAudio(db, recording, (hydrated) => runGeneration({ ...study, ...hydrated, report_english_variant: reportEnglishVariant, gpt_audio_settings: gptAudioSettings, report_generation_settings: reportingSettings }, template, transcriptionSettings));
		if (typeof text !== 'string' || !text.trim())
			throw recordingError('Report generation returned no text.', 502);
		assertLease();
		const path = saveRecordingReport(db, recordingId, text, directory);
		return { ok: true, path, text };
	});
}

export async function transcribeRecording(db, studyId, recordingId, transcribe = transcribeRecordingAudio) {
	assertStudyActive(db, studyId);
	const recording = getRecording(db, studyId, recordingId);
	if (!recording) throw recordingError('Recording not found', 404);
	if (recording.processing) throw recordingError('Recording is already being processed.', 409);
	if (!recording.audio_parts.length) throw recordingError('Audio file not found on server', 404);
	const settings = getTranscriptionSettings(db);
	if (transcribe === transcribeRecordingAudio) {
		const key = { openai: 'OPENAI_API_KEY', elevenlabs: 'ELEVENLABS_API_KEY', gemini: 'GEMINI_API_KEY' }[settings.provider];
		if (!process.env[key]) throw recordingError(`Set ${key} to enable transcription.`, 501);
	}
	const gptAudioSettings = isAudioModel(settings) ? getGptAudioSettings(db) : undefined;
	return withRecordingLease(db, recordingId, async (assertLease) => {
		const text = await withRecordingAudio(db, recording, (hydrated) => transcribe({ ...hydrated, gpt_audio_settings: gptAudioSettings }, settings));
		if (typeof text !== 'string' || !text.trim()) throw recordingError('Transcription returned no text.', 502);
		assertLease();
		return { ok: true, text };
	});
}

async function withRecordingLease(db, recordingId, action) {
	const started = Math.floor(Date.now() / 1000);
	const claimed = db
		.prepare(
			'UPDATE study_recordings SET processing = 1, processing_started_at = ? WHERE id = ? AND processing = 0'
		)
		.run(started, recordingId);
	if (!claimed.changes) throw recordingError('Recording is already being processed.', 409);
	let leaseTimestamp = started;
	const heartbeat = setInterval(() => {
		const next = Math.floor(Date.now() / 1000);
		try {
			const updated = db.prepare('UPDATE study_recordings SET processing_started_at = ? WHERE id = ? AND processing = 1 AND processing_started_at = ?').run(next, recordingId, leaseTimestamp);
			if (updated.changes) leaseTimestamp = next;
		} catch { /* The processing lease will expire if the database is unavailable. */ }
	}, 60_000);
	heartbeat.unref();
	try {
		return await action(() => {
			if (!db.prepare('SELECT 1 FROM study_recordings WHERE id = ? AND processing = 1 AND processing_started_at = ?').get(recordingId, leaseTimestamp))
				throw recordingError('Recording processing lease expired. The previous report has been preserved.', 409);
		});
	} finally {
		clearInterval(heartbeat);
		db.prepare(
			'UPDATE study_recordings SET processing = 0, processing_started_at = NULL WHERE id = ? AND processing_started_at = ?'
		).run(recordingId, leaseTimestamp);
	}
}
