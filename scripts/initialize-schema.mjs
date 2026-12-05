export function initializeSchema(db, schema, { resetTestStudies = false } = {}) {
	const columns = db
		.prepare('PRAGMA table_info(studies)')
		.all()
		.map((column) => column.name);
	const legacy = columns.includes('patient_id');
	if (legacy && !resetTestStudies) {
		throw new Error(
			'Legacy patient-linked test data detected. Back up the database, then set RESET_TEST_STUDIES=1 when running db:init to replace test patients and studies. Users and templates are retained.'
		);
	}
	const migrateRecordings = !legacy && columns.includes('audio_report_path');
	const foreignKeys = db.pragma('foreign_keys', { simple: true });
	// Rebuild the parent table without rewriting or cascading existing child references.
	db.pragma('foreign_keys = OFF');
	try {
		db.transaction(() => {
			const previousRecordingColumns = db
				.prepare('PRAGMA table_info(study_recordings)')
				.all()
				.map((column) => column.name);
			if (legacy) {
				db.exec(`
					DROP TRIGGER IF EXISTS trg_studies_ai_set_age;
					DROP TRIGGER IF EXISTS trg_studies_au_set_age;
					DROP TRIGGER IF EXISTS trg_patients_au_propagate_age;
					DROP TABLE IF EXISTS telegram_voice_deletions;
					DROP TABLE IF EXISTS study_telegram_voices;
					DROP TABLE IF EXISTS recording_examinations;
					DROP TABLE IF EXISTS recording_audio_parts;
					DROP TABLE IF EXISTS study_recordings;
					DROP TABLE IF EXISTS pending_voice;
					DROP TABLE IF EXISTS pending_telegram;
					DROP TABLE studies;
					DROP TABLE patients;
				`);
			}
			if (migrateRecordings) {
				const definition = schema.match(
					/CREATE TABLE\s+IF NOT EXISTS studies\s*\([\s\S]*?\n {2}\);/
				);
				if (!definition) throw new Error('Missing studies schema');
				db.exec(definition[0].replace('IF NOT EXISTS studies', 'IF NOT EXISTS studies_new'));
				const targetColumns = db
					.prepare('PRAGMA table_info(studies_new)')
					.all()
					.map((c) => c.name);
				const shared = targetColumns.filter((column) => columns.includes(column));
				db.exec(
					`INSERT INTO studies_new (${shared.join(',')}) SELECT ${shared.join(',')} FROM studies`
				);
				db.exec(
					`UPDATE studies_new SET source_modality = (SELECT code FROM modalities WHERE id = studies_new.modality_id)`
				);
				const saved = db.prepare('SELECT * FROM studies').all();
				db.exec('DROP TABLE studies; ALTER TABLE studies_new RENAME TO studies;');
				db.exec(schema);
				const insert = db.prepare(`INSERT INTO study_recordings
					(study_id, modality_id, exam_type_id, exam_details, audio_report_path, text_report_path, resident_checked, attending_checked)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
				for (const study of saved) {
					if (
						study.audio_report_path ||
						study.text_report_path ||
						study.resident_checked ||
						study.attending_checked
					)
						insert.run(
							study.id,
							study.modality_id,
							study.exam_type_id,
							study.exam_details || '',
							study.audio_report_path,
							study.text_report_path,
							study.resident_checked,
							study.attending_checked
						);
				}
			} else {
				db.exec(schema);
			}
			function addColumn(table, name, definition) {
				if (
					!db
						.prepare(`PRAGMA table_info(${table})`)
						.all()
						.some((column) => column.name === name)
				)
					db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
			}
			addColumn(
				'storage_restore_requests',
				'audio_mode',
				"TEXT NOT NULL DEFAULT 'download' CHECK (audio_mode IN ('remote', 'download'))"
			);
			addColumn('studies', 'study_key', "TEXT NOT NULL DEFAULT ''");
			addColumn('studies', 'patient_fullname', "TEXT NOT NULL DEFAULT ''");
			db.exec(`UPDATE studies SET patient_fullname = trim(patient_firstname || ' ' || patient_lastname)
				WHERE trim(patient_fullname) = ''`);
			const examinationColumns = db.prepare('PRAGMA table_info(recording_examinations)').all();
			if (!examinationColumns.some((column) => column.name === 'exam_details') ||
				!examinationColumns.some((column) => column.name === 'position' && column.pk === 2)) {
				const definition = schema.match(/CREATE TABLE IF NOT EXISTS recording_examinations\s*\([\s\S]*?\n\);/);
				if (!definition) throw new Error('Missing recording examinations schema');
				db.exec(definition[0].replace('IF NOT EXISTS recording_examinations', 'recording_examinations_new'));
				const details = examinationColumns.some((column) => column.name === 'exam_details') ? 'x.exam_details' : "coalesce(r.exam_details, '')";
				db.exec(`INSERT INTO recording_examinations_new(recording_id, exam_type_id, position, exam_details)
					SELECT x.recording_id, x.exam_type_id, x.position, ${details}
					FROM recording_examinations x JOIN study_recordings r ON r.id = x.recording_id;
					DROP TABLE recording_examinations;
					ALTER TABLE recording_examinations_new RENAME TO recording_examinations;`);
			}
			db.exec(`INSERT OR IGNORE INTO recording_examinations(recording_id, exam_type_id, position, exam_details)
				SELECT r.id, r.exam_type_id, 0, coalesce(r.exam_details, '') FROM study_recordings r
				WHERE r.exam_type_id IS NOT NULL AND NOT EXISTS
				(SELECT 1 FROM recording_examinations e WHERE e.recording_id = r.id)`);
			addColumn('studies', 'disabled', 'INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1))');
			addColumn('studies', 'telegram_send_started_at', 'INTEGER');
			addColumn('studies', 'is_free_report', 'INTEGER NOT NULL DEFAULT 0 CHECK (is_free_report IN (0, 1))');
			addColumn('studies', 'free_report_owner_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
			addColumn('studies', 'free_report_created_at', 'INTEGER');
			db.exec('CREATE INDEX IF NOT EXISTS idx_free_reports_owner ON studies(is_free_report, free_report_owner_id, free_report_created_at)');
			db.exec(`INSERT OR IGNORE INTO study_telegram_voices(study_id,chat_id,message_id)
				SELECT study_id,chat_id,reply_message_id FROM pending_voice p WHERE NOT EXISTS
				(SELECT 1 FROM telegram_voice_deletions d WHERE d.chat_id = p.chat_id AND d.message_id = p.reply_message_id)`);
			addColumn('studies', 'needs_attention', 'INTEGER NOT NULL DEFAULT 0 CHECK (needs_attention IN (0, 1))');
			addColumn('studies', 'attention_note', "TEXT NOT NULL DEFAULT '' CHECK (length(attention_note) <= 300)");
			addColumn('users', 'telegram_user_id', 'TEXT');
			addColumn('users', 'can_sign_as_attending', 'INTEGER NOT NULL DEFAULT 0 CHECK (can_sign_as_attending IN (0, 1))');
			const userColumns = db
				.prepare('PRAGMA table_info(users)')
				.all()
				.map((column) => column.name);
			if (userColumns.some((name) => ['email', 'tel', 'telephone', 'phone'].includes(name))) {
				const definition = schema.match(/CREATE TABLE\s+IF NOT EXISTS users\s*\([\s\S]*?\n {2}\);/);
				if (!definition) throw new Error('Missing users schema');
				const previousSequence =
					db.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get()?.seq || 0;
				db.exec(definition[0].replace('IF NOT EXISTS users', 'users_new'));
				db.exec(
					'INSERT INTO users_new(id,full_name,role,telegram_user_id,can_sign_as_attending) SELECT id,full_name,role,telegram_user_id,can_sign_as_attending FROM users; DROP TABLE users; ALTER TABLE users_new RENAME TO users;'
				);
				db.prepare("UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name='users'").run(
					previousSequence
				);
			}
			const registrationDefinition = db
				.prepare(
					"SELECT sql FROM sqlite_master WHERE type='table' AND name='telegram_registrations'"
				)
				.get().sql;
			if (!registrationDefinition.includes("'typist'")) {
				const definition = schema.match(
					/CREATE TABLE IF NOT EXISTS telegram_registrations\s*\([\s\S]*?\n\);/
				);
				if (!definition) throw new Error('Missing Telegram registration schema');
				const previousSequence =
					db.prepare("SELECT seq FROM sqlite_sequence WHERE name='telegram_registrations'").get()
						?.seq || 0;
				db.exec(
					definition[0].replace(
						'IF NOT EXISTS telegram_registrations',
						'telegram_registrations_new'
					)
				);
				const shared = db
					.prepare('PRAGMA table_info(telegram_registrations)')
					.all()
					.map((column) => column.name)
					.join(',');
				db.exec(
					`INSERT INTO telegram_registrations_new(${shared}) SELECT ${shared} FROM telegram_registrations; DROP TABLE telegram_registrations; ALTER TABLE telegram_registrations_new RENAME TO telegram_registrations;`
				);
				db.prepare(
					"UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name='telegram_registrations'"
				).run(previousSequence);
			}
			db.exec(schema);
			db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_telegram_id ON users(telegram_user_id)');
			for (const [name, definition] of [
				['corresponding_resident_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL'],
				['sender_user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL'],
				['sender_role', "TEXT CHECK (sender_role IN ('resident','attending','admin','typist'))"],
				[
					'source',
					"TEXT NOT NULL DEFAULT 'legacy' CHECK (source IN ('browser','telegram','legacy'))"
				],
				['resident_signed_by_user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL'],
				['attending_signed_by_user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL'],
				['resident_signed_at', 'TEXT'],
				['attending_signed_at', 'TEXT'],
				['typist_checked', 'INTEGER NOT NULL DEFAULT 0'],
				['typist_signed_by_user_id', 'INTEGER REFERENCES users(id)'],
				['typist_signed_at', 'TEXT']
			])
				addColumn('study_recordings', name, definition);
			if (
				!previousRecordingColumns.includes('corresponding_resident_id') &&
				(previousRecordingColumns.length || migrateRecordings)
			)
				db.exec(
					"UPDATE study_recordings SET corresponding_resident_id = (SELECT corresponding_resident_id FROM studies WHERE studies.id = study_recordings.study_id), source = 'legacy'"
				);
			addColumn('pending_voice', 'parent_voice_job_id', 'INTEGER REFERENCES pending_voice(id) ON DELETE CASCADE');
			addColumn('pending_voice', 'recording_id', 'INTEGER REFERENCES study_recordings(id) ON DELETE CASCADE');
			addColumn('study_telegram_voices', 'parent_message_id', 'INTEGER');
			addColumn('study_telegram_voices', 'sender_name', "TEXT NOT NULL DEFAULT ''");
			addColumn('study_telegram_voices', 'message_kind', "TEXT NOT NULL DEFAULT 'voice' CHECK (message_kind IN ('voice', 'audio'))");
			addColumn('study_telegram_voices', 'chat_username', "TEXT NOT NULL DEFAULT ''");
			db.exec(`UPDATE study_telegram_voices AS v SET parent_message_id = (
				SELECT parent.reply_message_id FROM pending_voice child JOIN pending_voice parent ON parent.id = child.parent_voice_job_id
				WHERE child.chat_id = v.chat_id AND child.reply_message_id = v.message_id
			) WHERE parent_message_id IS NULL`);
			addColumn(
				'pending_voice',
				'sender_user_id',
				'INTEGER REFERENCES users(id) ON DELETE SET NULL'
			);
			addColumn(
				'pending_voice',
				'sender_role',
				"TEXT CHECK (sender_role IN ('resident','attending'))"
			);
			db.exec(
				'DROP TABLE IF EXISTS study_import_components; DROP TABLE IF EXISTS study_import_mappings;'
			);
			if (db.pragma('foreign_key_check').length)
				throw new Error('Schema migration failed foreign key validation');
		})();
	} finally {
		db.pragma(`foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
	}
	return { reset: legacy };
}
