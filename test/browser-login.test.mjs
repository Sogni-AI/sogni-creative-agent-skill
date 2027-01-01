import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { browserLogin, canOpenBrowser, prepareCredentialsFile, saveApiKey } from '../browser-login.mjs';

const KEY = 'sogni_dev_0123456789abcdef';

/** Sogni's token endpoint, which checks the code's challenge as the real one does. */
async function sogni(t, answer = () => [200, { access_token: KEY, token_type: 'Bearer', scope: 'sogni:key' }]) {
  const forms = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/account/me') {
      res.end(JSON.stringify(req.headers['api-key'] === KEY ? { data: { username: 'yourname' } } : {}));
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    forms.push({ path: req.url, type: req.headers['content-type'], ...Object.fromEntries(new URLSearchParams(raw)) });
    const [status, body] = await answer();
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { api: `http://127.0.0.1:${server.address().port}`, forms };
}

/** Run a sign-in and its browser side together, so that a failed check in either one ends the test. */
async function signIn(api, person, options) {
  let side;
  let key;
  await Promise.all([
    browserLogin({ api, timeoutMs: 10_000, save: (made) => { key = made; }, ...options, onUrl: (url) => { side = person(url); } }),
    new Promise((resolve, reject) => { setTimeout(() => Promise.resolve(side).then(resolve, reject), 50); }),
  ]);
  return key;
}

/** What the person's browser does after they decide on the approval page. */
function approve(link, api, change = {}) {
  const url = new URL(link);
  const back = new URL(url.searchParams.get('redirect_uri'));
  back.search = new URLSearchParams({ code: 'sogni_mcc_code', state: url.searchParams.get('state'), iss: api, ...change });
  for (const [name, value] of [...back.searchParams]) if (value === 'undefined') back.searchParams.delete(name);
  return fetch(back);
}

test('a sign-in asks for a key with PKCE and returns it only for its own answer', async (t) => {
  const { api, forms } = await sogni(t);
  let link;
  const shown = [];
  const key = await signIn(api, async (url) => {
    link = new URL(url);
    for (const change of [{ state: 'other' }, { iss: 'https://example.org' }, { iss: undefined }, { code: undefined }]) {
      shown.push((await approve(url, api, change)).status);
    }
    const back = link.searchParams.get('redirect_uri');
    // The right answer in the wrong kind of request, and `GET //`, which has no address at all.
    const { port } = new URL(back);
    const right = `/callback?${new URLSearchParams({ code: 'sogni_mcc_code', state: link.searchParams.get('state'), iss: api })}`;
    for (const change of [{ path: '//' }, { path: right.replace('callback', 'other') }, { method: 'POST' }, { headers: { Host: `localhost:${port}` } }]) {
      shown.push(await new Promise((resolve, reject) => {
        httpRequest({ host: '127.0.0.1', port, path: right, ...change }, res => resolve(res.resume().statusCode)).on('error', reject).end();
      }));
    }
    await assert.rejects(fetch(`http://[::1]:${port}/`), 'only this computer can reach it');
    assert.equal(forms.length, 0);
    const page = await approve(url, api);
    shown.push(page.status);
    assert.match(await page.text(), /signed in to Sogni/);
  });
  assert.equal(key, KEY);
  assert.deepEqual(shown, [404, 404, 404, 404, 404, 404, 404, 404, 200]);
  const asked = Object.fromEntries(link.searchParams);
  assert.equal(link.origin + link.pathname, `${api}/oauth/authorize`);
  assert.match(asked.redirect_uri, /^http:\/\/127\.0\.0\.1:\d{4,5}\/callback$/);
  assert.match(asked.state, /^[\w-]{43}$/);
  assert.deepEqual({ ...asked, redirect_uri: 0, state: 0, code_challenge: 0 }, {
    client_id: 'sogni-agent', response_type: 'code', resource: api, code_challenge_method: 'S256', redirect_uri: 0, state: 0, code_challenge: 0,
  });
  assert.equal(forms.length, 1);
  const [{ code_verifier: verifier, ...form }] = forms;
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), asked.code_challenge);
  assert.ok(!link.href.includes(verifier));
  assert.deepEqual(form, { path: '/oauth/token', type: 'application/x-www-form-urlencoded;charset=UTF-8', grant_type: 'authorization_code',
    client_id: 'sogni-agent', code: 'sogni_mcc_code', redirect_uri: asked.redirect_uri, resource: api });
  await assert.rejects(approve(link.href, api), 'the port closes once the sign-in ends');
});

test('a refusal, a rejected code, an odd reply and no answer each end with a reason and no key', async (t) => {
  const refused = await sogni(t, () => [400, { error: 'invalid_grant' }]);
  const odd = await sogni(t, () => [200, { access_token: 'x\nSOGNI_API_KEY=y' }]);
  const page = [];
  const attempt = (api, change, options) => signIn(api, async (url) => {
    if (change) page.push(await (await approve(url, api, change)).text());
  }, options);
  await assert.rejects(attempt(refused.api, { code: undefined, error: 'access_denied' }), { code: 'LOGIN_DENIED' });
  assert.equal(refused.forms.length, 0);
  await assert.rejects(attempt(refused.api, { code: undefined, error: 'invalid_target' }), { code: 'LOGIN_FAILED' });
  await assert.rejects(attempt(refused.api, {}), { code: 'LOGIN_FAILED' });
  await assert.rejects(attempt(odd.api, {}), { code: 'LOGIN_FAILED' });
  const offline = () => Promise.reject(new TypeError('fetch failed'));
  await assert.rejects(attempt(refused.api, {}, { fetchImpl: offline }), { code: 'LOGIN_FAILED', hint: /revoke it/ });
  await assert.rejects(attempt(refused.api, null, { timeoutMs: 20 }), { code: 'LOGIN_TIMEOUT' });
  assert.equal(page.length, 5);
  for (const html of page) assert.match(html, /not signed in/);
});

test('the page says "signed in" only once the key is saved, however late the approval came', async (t) => {
  const slow = await sogni(t, async () => {
    await new Promise(resolve => { setTimeout(resolve, 400); });
    return [200, { access_token: KEY }];
  });
  // The time limit ends while Sogni still makes the key. A reloaded page does not ask for a second one.
  assert.equal(await signIn(slow.api, async (url) => {
    const replies = await Promise.all([approve(url, slow.api), approve(url, slow.api)]);
    assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 404]);
  }, { timeoutMs: 250 }), KEY);
  assert.equal(slow.forms.length, 1);

  const { api } = await sogni(t);
  let page;
  const save = () => { throw Object.assign(new Error('disk full'), { code: 'CREDENTIALS_UNWRITABLE' }); };
  await assert.rejects(signIn(api, (url) => { page = approve(url, api).then(reply => reply.text()); }, { save }), { code: 'CREDENTIALS_UNWRITABLE' });
  assert.match(await page, /not signed in/);
});

test('a browser opens only where the person can see it', () => {
  assert.equal(canOpenBrowser({}, 'darwin'), true);
  assert.equal(canOpenBrowser({}, 'win32'), true);
  assert.equal(canOpenBrowser({ SSH_CONNECTION: '10.0.0.1 1 10.0.0.2 22' }, 'darwin'), false);
  assert.equal(canOpenBrowser({}, 'linux'), false);
  for (const env of [{ DISPLAY: ':0' }, { WAYLAND_DISPLAY: 'wayland-0' }, { WSL_DISTRO_NAME: 'Ubuntu' }]) assert.equal(canOpenBrowser(env, 'linux'), true);
});

test('the key is saved privately, replaces only the old key and keeps everything else', { skip: process.platform === 'win32' }, (t) => {
  const home = mkdtempSync(join(tmpdir(), 'sogni-login-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'new', 'credentials');
  prepareCredentialsFile(path);
  assert.deepEqual(readdirSync(dirname(path)), []);
  saveApiKey(path, KEY);
  assert.equal(readFileSync(path, 'utf8'), `SOGNI_API_KEY=${KEY}\n`);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);

  const real = join(home, 'real');
  writeFileSync(real, '\uFEFF# mine\r\nexport SOGNI_API_KEY = "old"\r\nOTHER=1\nSOGNI_API_KEY_NOTE=keep\nSOGNI_API_KEY=older\n\n', { mode: 0o644 });
  const link = join(home, 'link');
  symlinkSync(real, link);
  saveApiKey(link, KEY);
  assert.equal(readFileSync(real, 'utf8').replace('\uFEFF', ''), `# mine\nOTHER=1\nSOGNI_API_KEY_NOTE=keep\nSOGNI_API_KEY=${KEY}\n`);
  assert.equal(statSync(real).mode & 0o777, 0o600);

  const early = join(home, 'early');
  symlinkSync(join('later', 'credentials'), early);
  prepareCredentialsFile(early);
  saveApiKey(early, KEY);
  assert.ok(lstatSync(early).isSymbolicLink());
  assert.equal(readFileSync(join(home, 'later', 'credentials'), 'utf8'), `SOGNI_API_KEY=${KEY}\n`);
});

test('a file that cannot take the key is refused before the browser opens', { skip: process.platform === 'win32' || process.getuid() === 0 }, (t) => {
  const home = mkdtempSync(join(tmpdir(), 'sogni-login-'));
  const locked = join(home, 'locked');
  t.after(() => { chmodSync(locked, 0o700); rmSync(home, { recursive: true, force: true }); });
  mkdirSync(locked);
  writeFileSync(join(locked, 'credentials'), 'OTHER=1\n');
  const link = join(home, 'link');
  symlinkSync(join(locked, 'credentials'), link);
  chmodSync(locked, 0o500);
  const unreadable = join(home, 'unreadable');
  writeFileSync(unreadable, 'OTHER=1\n', { mode: 0o200 });
  const loop = join(home, 'loop');
  symlinkSync(loop, loop);
  for (const path of [join(locked, 'credentials'), link, unreadable, home, loop]) {
    assert.throws(() => prepareCredentialsFile(path), { code: 'CREDENTIALS_UNWRITABLE' }, path);
  }
  assert.deepEqual(readdirSync(home).sort(), ['link', 'locked', 'loop', 'unreadable']);
});

function cli(t, args, env = {}) {
  const home = mkdtempSync(join(tmpdir(), 'sogni-login-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // SSH_CONNECTION keeps the run from opening a real browser.
  const child = spawn(process.execPath, ['sogni-agent.mjs', ...args, '--no-update-check'], { env: {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, NODE_NO_WARNINGS: '1', SSH_CONNECTION: 'test', SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1', ...env,
  } });
  const run = { stdout: '', stderr: '', file: join(home, '.config', 'sogni', 'credentials') };
  child.stdout.on('data', chunk => { run.stdout += chunk; });
  run.link = new Promise((resolve, reject) => child.on('close', () => reject(new Error(run.stderr))).stderr.on('data', chunk => {
    run.stderr += chunk;
    const link = /^http\S+\/oauth\/authorize\S+$/m.exec(run.stderr);
    if (link) resolve(link[0]);
  }));
  run.link.catch(() => {});
  run.exit = new Promise(resolve => child.on('close', resolve));
  t.after(() => child.kill());
  return run;
}

test('`sogni-agent login` saves the key and never prints it', async (t) => {
  const { api } = await sogni(t);
  const run = cli(t, ['login', '--json'], { SOGNI_API_BASE_URL: api });
  await approve(await run.link, api);
  assert.equal(await run.exit, 0, run.stderr);
  assert.equal(readFileSync(run.file, 'utf8'), `SOGNI_API_KEY=${KEY}\n`);
  const { timestamp, ...reply } = JSON.parse(run.stdout);
  assert.ok(timestamp);
  assert.deepEqual(reply, { success: true, type: 'login', newKey: true, username: 'yourname', credentialsPath: run.file });
  assert.ok(!(run.stdout + run.stderr).includes(KEY));
});

test('`sogni-agent login` keeps an existing key unless asked to replace it, and refuses anything that is not a login', async (t) => {
  const { api, forms } = await sogni(t);
  const kept = cli(t, ['login'], { SOGNI_API_KEY: 'mine', SOGNI_API_BASE_URL: api });
  assert.equal(await kept.exit, 0);
  assert.match(kept.stdout, /already has a Sogni API key/);
  assert.equal(existsSync(kept.file), false);
  const replaced = cli(t, ['login', '--replace'], { SOGNI_API_KEY: 'mine', SOGNI_API_BASE_URL: api });
  await approve(await replaced.link, api);
  assert.equal(await replaced.exit, 0);
  assert.match(replaced.stdout, /Signed in to Sogni as yourname\.[\s\S]*previous key still works/);
  const denied = cli(t, ['login', '--json'], { SOGNI_API_BASE_URL: api });
  await approve(await denied.link, api, { code: undefined, error: 'access_denied' });
  assert.equal(await denied.exit, 1);
  assert.equal(JSON.parse(denied.stdout).errorCode, 'LOGIN_DENIED');
  assert.equal(existsSync(denied.file), false);
  const prompt = cli(t, ['login', 'page', 'for', 'a', 'bakery']);
  assert.equal(await prompt.exit, 1);
  assert.match(prompt.stderr, /Unknown option for login: page/);
  assert.equal(forms.length, 1);
});
