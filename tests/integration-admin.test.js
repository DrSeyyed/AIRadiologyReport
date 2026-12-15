import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { createIntegrationAdmin } from '../src/lib/server/integration-admin.js';
import { withIntegrationConfigurationLock } from '../src/lib/server/integration-coordination.js';

const keys = ['OPENAI_API_KEY', 'ELEVENLABS_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_WEBHOOK_BASE_URL'];
const admin = { user: { id: 1, role: 'admin' } };
function fixture(overrides = {}) {
	const env = { OPENAI_API_KEY: 'legacy-openai' };
	const saved = {};
	const calls = [];
	const state = { maintenance: false, webhook: 'unconfigured', failWebhook: false };
	const options = { env,
		resolveSettings: () => ({ ...env, ...saved }),
		readSettings: () => ({ encryptionConfigured: true, fields: Object.fromEntries(keys.map(key => [key, {
			configured: Boolean(saved[key] ?? env[key]), source: Object.hasOwn(saved, key) ? 'admin' : env[key] ? 'environment' : 'unset',
			...(['TELEGRAM_CHAT_ID', 'TELEGRAM_WEBHOOK_BASE_URL'].includes(key) ? { value: saved[key] ?? env[key] ?? '' } : {})
		}])) }),
		saveSettings: (updates) => { calls.push(['save', { ...updates }]); Object.assign(saved, updates); },
		applySettings: () => { calls.push(['apply']); Object.assign(env, saved); },
		maintenanceStatus: () => ({ enabled: state.maintenance }),
		pendingRestore: () => ({ pending: false, fields: [] }),
		getDatabase: () => { calls.push(['database']); return {}; },
		webhook: () => ({ status: () => ({ state: state.webhook }), register: async () => {
			calls.push(['register']); if (state.failWebhook) throw new Error('private-token'); state.webhook = 'registered';
		}, remove: async () => { calls.push(['remove']); state.webhook = 'removed'; } }),
		generateSecret: () => 'generated_secret', ...overrides };
	const route = createIntegrationAdmin(options);
	async function action(name, values = {}, locals = admin) {
		const body = values instanceof URLSearchParams ? values : new URLSearchParams(values);
		return route.actions[name]({ locals, request: new Request('http://localhost/admin/integrations', { method: 'POST', body }) });
	}
	return { env, saved, state, calls, route, action };
}

test('integration UI compiles with collapsed advanced controls and preserves private fields and actions', async () => {
	const source = readFileSync(new URL('../src/routes/admin/integrations/+page.svelte', import.meta.url), 'utf8');
	for (const generate of ['client', 'server']) {
		assert.deepEqual(compile(source, { generate }).warnings, []);
	}
	const moduleUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
	const compiled = compile(source, { generate: 'server' }).js.code.replace(
		/from (['"])([^'"]+)\1/g,
		(_statement, _quote, specifier) => `from ${JSON.stringify(specifier === '$app/forms' ? moduleUrl('export function enhance(){}') : import.meta.resolve(specifier))}`
	);
	const Page = (await import(moduleUrl(compiled))).default;
	const f = fixture({ pendingRestore: () => ({ pending: true, fields: ['OPENAI_API_KEY'] }) });
	const data = f.route.load({ locals: admin });
	const body = render(Page, { props: { data } }).body;
	for (const action of ['saveProviders', 'saveTelegram', 'importEnvironment', 'registerWebhook', 'removeWebhook'])
		assert.ok(body.includes(`action="?/${action}"`), action);
	for (const key of keys) assert.ok(body.includes(`name="${key}"`), key);
	for (const key of keys.filter((key) => !['TELEGRAM_CHAT_ID', 'TELEGRAM_WEBHOOK_BASE_URL'].includes(key)))
		assert.match(body, new RegExp(`type="password" name="${key}"(?![^>]*value=)`));
	assert.doesNotMatch(body, /legacy-openai/);
	assert.doesNotMatch(body, /<details[^>]*\sopen(?:\s|>)/);
	for (const text of ['Private settings and restore behavior', 'Emergency bot replacement', 'REMOVE WEBHOOK', 'IMPORT SETTINGS', 'Credential restore pending', 'Waiting settings: OpenAI API key', 'pending restore will replace selected fields', 'Clear OpenAI API key'])
		assert.ok(body.includes(text), text);
	for (const heading of ['integration-providers-heading', 'integration-telegram-heading', 'integration-webhook-heading', 'integration-guidance-heading']) {
		assert.match(body, new RegExp(`<section[^>]*aria-labelledby="${heading}"`));
		assert.match(body, new RegExp(`id="${heading}"`));
	}
	assert.ok(body.indexOf('id="integration-providers-heading"') < body.indexOf('id="integration-telegram-heading"'));
	assert.ok(body.indexOf('id="integration-telegram-heading"') < body.indexOf('id="integration-guidance-heading"'));
	const visibleContent = body.replace(/<details\b[\s\S]*?<\/details>/g, '');
	for (const text of ['Webhook status', 'Retiring a bot?', 'Clear OpenAI API key', 'pending restore will replace selected fields'])
		assert.ok(visibleContent.includes(text), text);
	const errors = render(Page, { props: { data: { ...data, webhook: { state: 'error', error: 'Webhook needs retry' } }, form: { error: 'Save failed', webhookError: 'Registration failed' } } }).body.replace(/<details\b[\s\S]*?<\/details>/g, '');
	for (const text of ['Save failed', 'Registration failed', 'Webhook needs retry']) assert.ok(errors.includes(text), text);
	const pendingError = render(Page, { props: { data: { ...data, pendingRestore: { pending: true, error: true }, maintenanceEnabled: true } } }).body;
	assert.match(pendingError, /Pending restore details are unavailable/);
	assert.match(pendingError, /Provider keys remain editable/);
	assert.equal((pendingError.match(/<fieldset disabled/g) ?? []).length, 3);
});

test('all integration data and actions require administrator before reading database, settings or forms', async () => {
	const f = fixture();
	for (const locals of [{}, { user: { id: 2, role: 'resident' } }]) {
		assert.throws(() => f.route.load({ locals }), cause => cause.status === (locals.user ? 403 : 302));
		for (const name of Object.keys(f.route.actions)) await assert.rejects(f.route.actions[name]({ locals, request: { formData() { assert.fail('must authenticate first'); } } }), cause => cause.status === (locals.user ? 403 : 302));
	}
	assert.deepEqual(f.calls, []);
	const loaded = f.route.load({ locals: admin });
	assert.doesNotMatch(JSON.stringify(loaded), /legacy-openai/);
	assert.equal(loaded.settings.fields.OPENAI_API_KEY.configured, true);
});

test('integration page exposes deferred selected fields only after administrator authentication', () => {
	let reads = 0;
	const pending = { pending: true, fields: ['OPENAI_API_KEY', 'TELEGRAM_CHAT_ID'], backupId: '1800000000-synthetic' };
	const f = fixture({ pendingRestore: () => { reads++; return pending; } });
	assert.throws(() => f.route.load({ locals: {} }), cause => cause.status === 302);
	assert.equal(reads, 0);
	assert.deepEqual(f.route.load({ locals: admin }).pendingRestore, pending);
	assert.equal(reads, 1);
});

test('provider blanks retain keys, explicit clears override environment, and updates apply immediately', async () => {
	const f = fixture();
	assert.equal((await f.action('saveProviders', { OPENAI_API_KEY: '', ELEVENLABS_API_KEY: 'new-elevenlabs' })).success, true);
	assert.deepEqual(f.saved, { ELEVENLABS_API_KEY: 'new-elevenlabs' });
	assert.equal(f.env.OPENAI_API_KEY, 'legacy-openai');
	assert.equal(f.env.ELEVENLABS_API_KEY, 'new-elevenlabs');
	await f.action('saveProviders', { clear_OPENAI_API_KEY: 'on' });
	assert.equal(f.env.OPENAI_API_KEY, '');
	f.state.maintenance = true;
	assert.equal((await f.action('saveProviders', { GEMINI_API_KEY: 'new-gemini' })).success, true);
});

test('forms reject duplicates, master key fields, nonstandard checkbox values and clear/replacement conflicts', async () => {
	for (const fields of [new URLSearchParams([['OPENAI_API_KEY', 'one'], ['OPENAI_API_KEY', 'two']]),
		{ STORAGE_ENCRYPTION_KEY: 'never-managed' }, { clear_OPENAI_API_KEY: 'true' }, { OPENAI_API_KEY: 'new', clear_OPENAI_API_KEY: 'on' }]) {
		const f = fixture();
		assert.equal((await f.action('saveProviders', fields)).status, 400);
		assert.deepEqual(f.saved, {});
	}
});

test('saving bot and website generates a protected secret and automatically registers webhook only after persistence and apply', async () => {
	const f = fixture();
	const result = await f.action('saveTelegram', { TELEGRAM_BOT_TOKEN: '12345:synthetic', TELEGRAM_CHAT_ID: '-100123', TELEGRAM_WEBHOOK_BASE_URL: 'https://pacs.example.com', TELEGRAM_WEBHOOK_SECRET: '' });
	assert.equal(result.success, true);
	assert.match(result.message, /automatically/);
	assert.equal(f.saved.TELEGRAM_WEBHOOK_SECRET, 'generated_secret');
	assert.equal(f.env.TELEGRAM_BOT_TOKEN, '12345:synthetic');
	assert.deepEqual(f.calls.map(call => call[0]), ['save', 'apply', 'database', 'register']);
	assert.doesNotMatch(JSON.stringify(result), /synthetic|generated_secret/);
});

test('webhook failures report saved-but-not-registered without rolling back credentials, allowing retry', async () => {
	const f = fixture();
	f.state.failWebhook = true;
	const result = await f.action('saveTelegram', { TELEGRAM_BOT_TOKEN: '12345:synthetic', TELEGRAM_WEBHOOK_BASE_URL: 'https://pacs.example.com' });
	assert.equal(result.success, true);
	assert.ok(result.webhookError);
	assert.equal(f.env.TELEGRAM_WEBHOOK_SECRET, 'generated_secret');
	assert.doesNotMatch(JSON.stringify(result), /private-token|generated_secret/);
	assert.equal((await f.action('registerWebhook')).status, 503);
	f.state.failWebhook = false;
	assert.equal((await f.action('registerWebhook')).success, true);
});

test('Telegram changes and remote mutations are blocked during maintenance, including queued configuration operations', async () => {
	const f = fixture();
	f.state.maintenance = true;
	for (const name of ['saveTelegram', 'registerWebhook', 'removeWebhook', 'importEnvironment']) assert.equal((await f.action(name)).status, 409);
	assert.deepEqual(f.calls, []);
	f.state.maintenance = false;
	let release;
	let started;
	const active = new Promise(resolve => { started = resolve; });
	const blocker = withIntegrationConfigurationLock(async () => { started(); await new Promise(resolve => { release = resolve; }); f.state.maintenance = true; });
	await active;
	const waiting = f.action('saveTelegram', { TELEGRAM_CHAT_ID: '-100456' });
	release();
	await blocker;
	assert.equal((await waiting).status, 409);
	assert.deepEqual(f.saved, {});
});

test('replacing bot requires explicit removal of original webhook and never drops pending messages', async () => {
	const f = fixture();
	f.env.TELEGRAM_BOT_TOKEN = '12345:old_bot';
	f.state.webhook = 'registered';
	assert.equal((await f.action('saveTelegram', { TELEGRAM_BOT_TOKEN: '54321:new_bot' })).status, 409);
	assert.equal((await f.action('removeWebhook', { confirmation: 'wrong' })).status, 400);
	assert.equal((await f.action('removeWebhook', { confirmation: 'REMOVE WEBHOOK' })).success, true);
	assert.equal((await f.action('saveTelegram', { TELEGRAM_BOT_TOKEN: '54321:new_bot' })).success, true);
	assert.equal(f.env.TELEGRAM_BOT_TOKEN, '54321:new_bot');
});

test('explicit emergency replacement recovers from an inaccessible old bot and rotates its webhook secret', async () => {
	const f = fixture();
	f.env.TELEGRAM_BOT_TOKEN = '12345:revoked_bot';
	f.env.TELEGRAM_WEBHOOK_SECRET = 'retired_secret';
	f.env.TELEGRAM_WEBHOOK_BASE_URL = 'https://site.example';
	f.state.webhook = 'error';
	assert.equal((await f.action('saveTelegram', { TELEGRAM_BOT_TOKEN: '54321:new_bot', replaceBotConfirmation: 'wrong' })).status, 400);
	assert.equal((await f.action('saveTelegram', { TELEGRAM_BOT_TOKEN: '54321:new_bot' })).status, 409);
	const result = await f.action('saveTelegram', { TELEGRAM_BOT_TOKEN: '54321:new_bot', replaceBotConfirmation: 'REPLACE BOT' });
	assert.equal(result.success, true);
	assert.match(result.message, /old bot webhook was not removed/);
	assert.equal(f.env.TELEGRAM_BOT_TOKEN, '54321:new_bot');
	assert.equal(f.env.TELEGRAM_WEBHOOK_SECRET, 'generated_secret');
	assert.equal(f.calls.some(([name]) => name === 'remove'), false);
});

test('rotation is explicit, secret blanks preserve current value, and secret/provider failures never echo inputs', async () => {
	const f = fixture();
	f.env.TELEGRAM_WEBHOOK_SECRET = 'old-secret';
	await f.action('saveTelegram', { TELEGRAM_WEBHOOK_SECRET: '' });
	assert.equal(f.env.TELEGRAM_WEBHOOK_SECRET, 'old-secret');
	assert.equal((await f.action('saveTelegram', { rotateWebhookSecret: 'on', TELEGRAM_WEBHOOK_SECRET: 'typed-secret' })).status, 400);
	await f.action('saveTelegram', { rotateWebhookSecret: 'on' });
	assert.equal(f.env.TELEGRAM_WEBHOOK_SECRET, 'generated_secret');
	const broken = fixture({ saveSettings: () => { throw new Error('provider-private-secret'); } });
	const result = await broken.action('saveProviders', { OPENAI_API_KEY: 'provider-private-secret' });
	assert.equal(result.status, 400);
	assert.doesNotMatch(JSON.stringify(result), /provider-private-secret/);
});

test('migration imports configured legacy environment keys without overwriting existing admin settings or master key', async () => {
	const f = fixture();
	f.saved.GEMINI_API_KEY = 'already-saved';
	f.env.STORAGE_ENCRYPTION_KEY = 'server-only';
	assert.equal((await f.action('importEnvironment', { confirmation: 'IMPORT SETTINGS' })).success, true);
	assert.equal(f.saved.OPENAI_API_KEY, 'legacy-openai');
	assert.equal(f.saved.GEMINI_API_KEY, 'already-saved');
	assert.equal(Object.hasOwn(f.saved, 'STORAGE_ENCRYPTION_KEY'), false);
});
