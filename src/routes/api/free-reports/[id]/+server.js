import { json } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { extractFreeReportDetails, getFreeReport, freeReportSnapshot, saveFreeReportDetails } from '$lib/server/free-reports.js';
import { recordingError } from '$lib/server/recordings.js';

function handler(action) {
	return async ({ locals, params, request }) => {
		try {
			if (!/^[1-9]\d*$/.test(params.id) || !Number.isSafeInteger(Number(params.id)))
				return json({ error: 'Invalid free report ID' }, { status: 400 });
			return json(await action(getDb(), Number(params.id), locals.user, request), { headers: { 'Cache-Control': 'private, no-store' } });
		} catch (error) {
			return json({ error: error.message }, { status: error.status || 500, headers: { 'Cache-Control': 'private, no-store' } });
		}
	};
}

export const GET = handler((db, id, user) => {
	const study = getFreeReport(db, id, user);
	return { study, snapshot: freeReportSnapshot(study) };
});
export const POST = handler((db, id, user) => extractFreeReportDetails(db, id, user));
export const PATCH = handler(async (db, id, user, request) => {
	getFreeReport(db, id, user);
	let body;
	try { body = await request.json(); }
	catch (error) {
		if (error instanceof SyntaxError) throw recordingError('Invalid JSON request.');
		throw error;
	}
	return saveFreeReportDetails(db, id, user, body);
});
