export function assertStudyAccess(study, user) {
	if (!user) throw Object.assign(new Error('Unauthorized'), { status: 401 });
	if (!study || (study.is_free_report && user.role !== 'admin' &&
		!(user.role === 'attending' && user.id === study.free_report_owner_id)))
		throw Object.assign(new Error('Study not found'), { status: 404 });
}

export function assertStudyRouteAccess(db, user, studyId, suffix, method) {
	const study = db.prepare('SELECT is_free_report, free_report_owner_id FROM studies WHERE id = ?').get(studyId);
	assertStudyAccess(study, user);
	if (study.is_free_report && suffix && !(suffix === '/attention' && method === 'PATCH') && suffix !== '/recordings' && !suffix.startsWith('/recordings/'))
		throw Object.assign(new Error('Use the Free reports page for this study.'), { status: 403 });
	if (study.is_free_report && !suffix && !['GET', 'HEAD', 'PATCH', 'DELETE'].includes(method))
		throw Object.assign(new Error('Review and save details on the Free reports page.'), { status: 403 });
}
