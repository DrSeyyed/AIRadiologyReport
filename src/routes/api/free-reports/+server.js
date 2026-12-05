import { json } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { listFreeReports } from '$lib/server/free-reports.js';

export function GET({ locals, url }) {
	try {
		return json(listFreeReports(getDb(), locals.user, url.searchParams), { headers: { 'Cache-Control': 'private, no-store' } });
	} catch (error) {
		return json({ error: error.message }, { status: error.status || 500 });
	}
}
