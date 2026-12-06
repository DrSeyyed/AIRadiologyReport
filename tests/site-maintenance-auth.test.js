import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';

const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

async function fixture(t) {
	const key = randomUUID();
	const password = 'synthetic-password';
	const users = ['admin', 'attending', 'resident', 'typist'].map((role, index) => ({
		id: index + 1, full_name: role, role, password_hash: bcrypt.hashSync(password, 4)
	}));
	const state = { maintenance: { enabled: true, phase: 'enabled', telegram: 'locked' },
		activating: false, sessions: new Map(), sessionWrites: 0, resolved: [] };
	state.db = { prepare: () => ({ get: (username) => users.find((user) => user.role === username) }) };
	globalThis[key] = state;
	t.after(() => delete globalThis[key]);
	const access = `globalThis[${JSON.stringify(key)}]`;
	const mocks = new Map([
		['$app/environment', 'export const building = true;'],
		['$lib/server/db', `export function getDb(){return ${access}.db;}`],
		['$lib/server/auth', `
			export function getSession(id){return ${access}.sessions.get(id);}
			export function createSession(userId){
				const state = ${access};
				const row = state.db.prepare().get(['admin','attending','resident','typist'][userId-1]);
				const id = 'session-' + ++state.sessionWrites;
				const user = {id:row.id,full_name:row.full_name,role:row.role};
				const expires_at = '2099-01-01T00:00:00Z';
				state.sessions.set(id,{user,session:{id,user_id:userId,expires_at}});
				return {id,user,expires_at};
			}
			export function destroySession(id){${access}.sessions.delete(id);}
		`],
		['$lib/server/site-maintenance.js', `export function siteMaintenanceStatus(){return ${access}.maintenance;}`],
		['$lib/server/restore-activation-runtime.js', `export const restoreActivation = {
			maintenance: () => ${access}.activating, request: operation => operation()
		};`],
		['$lib/server/voice-worker', 'export function startVoiceWorker(){throw new Error("Unexpected worker startup");}'],
		['$lib/server/study-notifications.js', 'export function startStudyNotificationWorker(){}'],
		['$lib/server/telegram-invitations.js', 'export function startGroupInvitationWorker(){}'],
		['$lib/server/telegram-study-refresh.js', 'export function startTelegramStudyRefreshWorker(){}'],
		['$lib/server/storage-worker.js', 'export function startStorageWorker(){}'],
		['$lib/server/integration-settings.js', 'export function applyIntegrationSettings(){}'],
		['$lib/server/study-access.js', 'export function assertStudyRouteAccess(){}'],
		['undici', 'export class ProxyAgent {} export function setGlobalDispatcher(){}']
	]);
	async function load(relativePath) {
		const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8')
			.replace(/from (['"])([^'"]+)\1/g, (_match, _quote, specifier) => {
				const target = mocks.has(specifier) ? moduleUrl(mocks.get(specifier)) :
					specifier === '$lib/server/maintenance-response.js' ?
						new URL('../src/lib/server/maintenance-response.js', import.meta.url).href : import.meta.resolve(specifier);
				return `from ${JSON.stringify(target)}`;
			});
		return import(moduleUrl(source));
	}
	const [{ handle }, { POST: login }, { POST: logout }] = await Promise.all([
		load('../src/hooks.server.js'), load('../src/routes/api/auth/login/+server.js'),
		load('../src/routes/api/auth/logout/+server.js')
	]);
	const jar = new Map();
	async function request(path, credentials) {
		const url = new URL(path, 'http://localhost');
		const event = { url, locals: {}, cookies: {
			get: (name) => jar.get(name), set: (name, value) => jar.set(name, value),
			delete: (name) => jar.delete(name)
		}, request: new Request(url, credentials ? { method: 'POST',
			headers: { 'content-type': 'application/json' }, body: JSON.stringify(credentials)
		} : path === '/api/auth/logout' ? { method: 'POST' } : {}) };
		return handle({ event, resolve: (resolved) => {
			state.resolved.push(path);
			if (path === '/api/auth/login') return login(resolved);
			if (path === '/api/auth/logout') return logout(resolved);
			return new Response('Resolved');
		} });
	}
	return { state, request, jar, credentials: (username, secret = password) => ({ username, password: secret }) };
}

test('after restore, an administrator can sign in, inspect maintenance and sign out without reopening the site', async (t) => {
	const { state, request, jar, credentials } = await fixture(t);
	assert.equal((await request('/admin/maintenance')).status, 503);
	assert.equal((await request('/login')).status, 200);
	const signedIn = await request('/api/auth/login', credentials('admin'));
	assert.equal(signedIn.status, 200);
	assert.equal((await signedIn.json()).user.role, 'admin');
	assert.ok(jar.get('session'));
	assert.equal((await request('/admin/maintenance')).status, 200);
	assert.equal((await request('/studies')).status, 200);
	assert.equal((await request('/api/auth/logout')).status, 200);
	assert.equal(jar.has('session'), false);
	assert.equal(state.sessions.size, 0);
	assert.equal((await request('/admin/maintenance')).status, 503);
	assert.equal(state.maintenance.enabled, true);
});

test('maintenance still rejects invalid credentials and non-administrator sign-in without creating sessions', async (t) => {
	const { state, request, jar, credentials } = await fixture(t);
	for (const input of [credentials('missing'), credentials('admin', 'wrong-password')])
		assert.equal((await request('/api/auth/login', input)).status, 401);
	for (const role of ['attending', 'resident', 'typist']) {
		const response = await request('/api/auth/login', credentials(role));
		assert.equal(response.status, 503);
		assert.equal((await response.json()).maintenance, true);
	}
	assert.equal(state.sessionWrites, 0);
	assert.equal(jar.has('session'), false);
	for (const path of ['/studies', '/api/studies', '/api/auth/login/extra', '/api/auth/login-extra'])
		assert.equal((await request(path)).status, 503);
	assert.equal((await request('/api/auth/logout')).status, 200);
	state.maintenance.enabled = false;
	assert.equal((await request('/api/auth/login', credentials('resident'))).status, 200);
	assert.equal((await request('/studies')).status, 200);
	state.maintenance.enabled = true;
	assert.equal((await request('/studies')).status, 503);
	assert.equal((await request('/api/auth/logout')).status, 200);
	assert.equal(jar.has('session'), false);
});

test('active restore activation blocks login and administrator requests before authentication or session changes', async (t) => {
	const { state, request, jar, credentials } = await fixture(t);
	state.sessions.set('existing', { user: { id: 1, role: 'admin' }, session: { id: 'existing' } });
	jar.set('session', 'existing');
	state.activating = true;
	for (const path of ['/login', '/api/auth/login', '/api/auth/logout', '/admin/maintenance']) {
		const response = await request(path, path === '/api/auth/login' ? credentials('admin') : undefined);
		assert.equal(response.status, 503);
		assert.match(await response.text(), /update or restore is in progress/);
	}
	assert.deepEqual(state.resolved, []);
	assert.equal(state.sessionWrites, 0);
	assert.equal(state.sessions.size, 1);
	assert.equal(jar.get('session'), 'existing');
});
