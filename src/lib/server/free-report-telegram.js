import { insertStudy } from './studies.js';
import { isTelegramPrivateMessage } from './telegram-private-menu.js';
import { getApprovedTelegramUser } from './telegram-registration.js';
import { queueVoiceReply } from './voice-worker.js';
import { telegramReplyMessageId } from './telegram-replies.js';
import { requestTelegramVoiceDeletion, processTelegramVoiceDeletion } from './telegram-voice-deletion.js';
import { sendBotMessage } from './telegram.js';
import { recordingError } from './recordings.js';
import { telegramDiagnostic } from './telegram-diagnostics.js';

export function queueFreeReportVoice(db, message, now = Math.floor(Date.now() / 1000)) {
	if (!isTelegramPrivateMessage(message) || !(message.voice || message.audio))
		throw recordingError('Send a new voice or audio message privately to this bot.');
	const sender = getApprovedTelegramUser(db, message.from.id);
	if (sender?.role !== 'attending') throw recordingError('Free reports are available to approved attendings only.', 403);
	const chatId = String(message.chat.id);
	return db.transaction(() => {
		const existing = db.prepare('SELECT study_id FROM free_report_origins WHERE chat_id = ? AND message_id = ?').get(chatId, message.message_id);
		if (existing) return { studyId: existing.study_id, duplicate: true };
		if (db.prepare('SELECT 1 FROM telegram_voice_deletions WHERE chat_id = ? AND message_id = ?').get(chatId, message.message_id))
			return { studyId: null, duplicate: true };
		if (telegramReplyMessageId(message)) {
			if (!queueVoiceReply(db, message, now)) throw recordingError('Reply to a linked, undeleted free-report voice, or send audio without a reply to start a new report.', 409);
			return { studyId: db.prepare('SELECT study_id FROM pending_voice WHERE chat_id = ? AND reply_message_id = ?').get(chatId, message.message_id).study_id, duplicate: true };
		}
		if (!Number.isSafeInteger(message.date) || message.date <= 0 || !Number.isFinite(new Date(message.date * 1000).getTime()))
			throw recordingError('The voice message has no valid send time.');
		const date = new Date(message.date * 1000);
		const parts = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
			timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
			hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
		}).formatToParts(date);
		const part = (type) => parts.find((entry) => entry.type === type).value;
		const studyId = insertStudy(db, {
			patient_code: `FREE-${chatId}-${message.message_id}`,
			patient_fullname: 'Unidentified (review voice)',
			exam_date_jalali: ['year', 'month', 'day'].map(part).join('-'),
			exam_time: ['hour', 'minute', 'second'].map(part).join(':'),
			corresponding_attending_id: sender.id
		});
		db.prepare('UPDATE studies SET is_free_report = 1, free_report_owner_id = ?, free_report_created_at = ? WHERE id = ?')
			.run(sender.id, message.date, studyId);
		db.prepare('INSERT INTO free_report_origins(chat_id, message_id, study_id) VALUES(?, ?, ?)').run(chatId, message.message_id, studyId);
		const fileId = message.voice?.file_id || message.audio?.file_id;
		if (typeof fileId !== 'string' || !fileId) throw recordingError('The voice message has no audio file.');
		const job = db.prepare(`INSERT INTO pending_voice(study_id, chat_id, reply_message_id, file_id, process_at, sender_user_id, sender_role)
			VALUES(?, ?, ?, ?, ?, ?, 'attending')`).run(studyId, chatId, message.message_id, fileId, now, sender.id);
		db.prepare('INSERT INTO study_telegram_voices(study_id, chat_id, message_id, message_kind) VALUES(?, ?, ?, ?)')
			.run(studyId, chatId, message.message_id, message.voice ? 'voice' : 'audio');
		telegramDiagnostic('voice_queued', { stage: 'queue', studyId, jobId: Number(job.lastInsertRowid), messageId: message.message_id });
		return { studyId, duplicate: false };
	})();
}

export async function handleFreeReportMessage(db, message, { send = sendBotMessage, deletion = processTelegramVoiceDeletion } = {}) {
	if (!isTelegramPrivateMessage(message)) return false;
	const remove = /^\/delete(?:@[A-Za-z0-9_]+)?\s*$/.test(message.text || '');
	if (!(message.voice || message.audio || remove)) return false;
	let text;
	try {
		if (remove) {
			requestTelegramVoiceDeletion(db, message);
			const complete = await deletion(db, { chatId: message.chat.id, messageId: telegramReplyMessageId(message) });
			text = complete ? 'Voice deleted. Any affected unsigned report was cleared.'
				: 'Voice removed from the website. Telegram/file cleanup is pending and will retry.';
		} else {
			const result = queueFreeReportVoice(db, message);
			if (result.duplicate) return true;
			text = `Free report #${result.studyId} created. Audio is queued for download. Open Free reports on the website to review details and create a report. Reply to this voice to append audio; reply with /delete to remove it. Normal AI provider charges apply.`;
		}
	} catch (error) {
		if (![400, 403, 404, 409].includes(error.status)) throw error;
		text = `Free report: ${error.message}`;
	}
	// Audio is already durable; a failed acknowledgement must not recreate it.
	try { await send(message.chat.id, text, message.message_id); }
	catch { console.warn('Free-report acknowledgement failed; the queued audio is unchanged.'); }
	return true;
}
