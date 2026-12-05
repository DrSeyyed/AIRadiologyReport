import { redirect, error } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { assertFreeReportUser, listFreeReports } from '$lib/server/free-reports.js';
import { listBodyParts } from '$lib/server/body-parts.js';

export function load({ locals, url }) {
	if (!locals.user) throw redirect(302, '/login');
	try {
		assertFreeReportUser(locals.user);
		const db = getDb();
		return {
			user: locals.user,
			...listFreeReports(db, locals.user, url.searchParams),
			modalities: db.prepare('SELECT id, code, name FROM modalities ORDER BY name').all(),
			exam_types: listBodyParts(db),
			residents: []
		};
	} catch (caught) { error(caught.status || 500, caught.message); }
}
