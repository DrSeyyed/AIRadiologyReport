import { error, fail, redirect } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { bodyPartId, listBodyParts, saveBodyPart, previewBodyParts, confirmBodyParts } from '$lib/server/body-parts.js';

function requireAdmin(locals) {
	if (!locals.user) throw redirect(302, '/login');
	if (locals.user.role !== 'admin') throw error(403, 'Forbidden');
}

export function load({ locals, url }) {
	requireAdmin(locals);
	const bodyParts = listBodyParts(getDb());
	let selected = null;
	if (url.searchParams.has('edit')) {
		let id;
		try {
			id = bodyPartId(url.searchParams.get('edit'));
		} catch (caught) {
			throw error(caught.status, caught.message);
		}
		selected = bodyParts.find((row) => row.id === id);
		if (!selected) throw error(404, 'Body part not found.');
	}
	return { bodyParts, selected };
}

async function save({ locals, request }, editing) {
	requireAdmin(locals);
	const form = await request.formData();
	const values = Object.fromEntries(['code', 'name', ...(editing ? ['id'] : [])].map((field) => [
		field, typeof form.get(field) === 'string' ? form.get(field) : ''
	]));
	try {
		saveBodyPart(getDb(), values);
		return { success: true, message: editing ? 'Body part updated.' : 'Body part added.' };
	} catch (caught) {
		if (!caught.status) throw caught;
		return fail(caught.status, { error: caught.message, values });
	}
}

export const actions = {
	create: (event) => save(event, false),
	update: (event) => save(event, true),
	preview: async ({ locals, request }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const bulkText = typeof form.get('bulkText') === 'string' ? form.get('bulkText') : '';
		try {
			return { bulkText, bulk: await previewBodyParts(getDb(), bulkText) };
		} catch (caught) {
			if (!caught.status) throw caught;
			return fail(caught.status, { error: caught.message, bulkText });
		}
	},
	confirm: async ({ locals, request }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const bulkText = typeof form.get('bulkText') === 'string' ? form.get('bulkText') : '';
		let proposal;
		try { proposal = JSON.parse(form.get('proposal')); }
		catch { return fail(400, { error: 'Invalid body-part preview. Prepare the list again.', bulkText }); }
		if (Array.isArray(proposal?.rows) && proposal.rows.length <= 300) {
			proposal.rows = proposal.rows.map((row, index) => ({
				...row, include: form.has(`include_${index}`),
				code: form.get(`code_${index}`), name: form.get(`name_${index}`)
			}));
		}
		try {
			const { added, skipped } = confirmBodyParts(getDb(), bulkText, proposal);
			return { success: true, message: `${added} body part(s) added; ${skipped} existing or repeated entry/entries skipped.` };
		} catch (caught) {
			if (!caught.status) throw caught;
			return fail(caught.status, { error: caught.message, bulkText, ...(Array.isArray(proposal?.rows) && proposal.rows.length <= 300 ? { bulk: proposal } : {}) });
		}
	}
};
