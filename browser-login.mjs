/**
 * `sogni-agent login`: the person approves in their browser and this computer
 * gets its own Sogni API key. Nobody copies a key, and it is never printed.
 *
 * A browser sign-in for native apps (RFC 8252 with PKCE): the browser returns a
 * one-time code to a port on this computer, and only this process holds the
 * verifier that turns the code into a key.
 */
import { spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs';
import { createServer } from 'http';
import { dirname, resolve } from 'path';

// The approval page stays open for ten minutes.
export const LOGIN_TIMEOUT_MS = 10 * 60_000;
const EXCHANGE_TIMEOUT_MS = 30_000;
const KEYS_PAGE = 'https://dashboard.sogni.ai/api-keys';

function loginError(code, message, hint) {
  return Object.assign(new Error(message), { code, hint });
}

/** False where no browser on this computer can reach the person: over SSH, or Linux without a display. */
export function canOpenBrowser(env = process.env, platform = process.platform) {
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  return platform !== 'linux' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY || env.WSL_DISTRO_NAME);
}

export function openBrowser(url, platform = process.platform) {
  const [command, ...args] = platform === 'darwin' ? ['open', url]
    : platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', url]
      : ['xdg-open', url];
  // The link is printed too, so a missing opener is not an error.
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

function page(title, text) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>:root{color-scheme:light dark}body{min-height:90vh;margin:0;display:grid;place-content:center;padding:24px;text-align:center;font:1rem/1.5 system-ui,sans-serif}h1{font-size:1.5rem;margin:0 0 8px}p{margin:0;opacity:.75}</style></head>
<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
}

async function redeem(api, form, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(`${api}/oauth/token`, {
      method: 'POST', body: new URLSearchParams(form), redirect: 'error', signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
    });
  } catch {
    throw loginError('LOGIN_FAILED', 'Could not reach Sogni to finish signing in.',
      `Check your connection and try again. If ${KEYS_PAGE} lists a new "Sogni Creative Agent" key, revoke it.`);
  }
  const body = await response.json().catch(() => ({}));
  if (response.ok && typeof body.access_token === 'string' && /^sogni_\w+$/.test(body.access_token)) return body.access_token;
  throw loginError('LOGIN_FAILED', 'Sogni did not accept this sign-in.', 'Run `sogni-agent login` again.');
}

/**
 * Gets a new API key and hands it to `save`. `onUrl` gets the link the person must open on this computer.
 * `api` and `issuer` are the same address, already checked by the caller.
 */
export async function browserLogin({ api, onUrl, save, fetchImpl = fetch, timeoutMs = LOGIN_TIMEOUT_MS }) {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const server = createServer();
  await new Promise((done, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', done);
  });
  const origin = `127.0.0.1:${server.address().port}`;
  const redirectUri = `http://${origin}/callback`;
  const url = new URL(`${api}/oauth/authorize`);
  url.search = new URLSearchParams({
    client_id: 'sogni-agent', response_type: 'code', redirect_uri: redirectUri, resource: api, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  let timer;
  try {
    await new Promise((done, reject) => {
      timer = setTimeout(() => reject(loginError('LOGIN_TIMEOUT', 'Nobody approved the sign-in in time.', 'Run `sogni-agent login` again.')), timeoutMs);
      let answered = false;
      server.on('request', (request, response) => {
        // Not every request holds an address: `GET //` has none.
        const target = URL.canParse(request.url, `http://${origin}`) ? new URL(request.url, `http://${origin}`) : null;
        const answer = target?.searchParams;
        // Someone can close the tab before the page arrives. Never wait for it.
        const reply = (status, title, text) => new Promise(sent => {
          setTimeout(sent, 1000).unref();
          response.writeHead(status, {
            'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'close', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
          });
          response.end(page(title, text), sent);
        });
        // Any page or program on this computer can send a request here. Only the answer to this sign-in counts.
        if (answered || request.method !== 'GET' || request.headers.host !== origin || target?.pathname !== '/callback'
          || answer.get('state') !== state || answer.get('iss') !== api || !(answer.get('code') || answer.get('error'))) {
          void reply(404, 'Nothing here', 'This is not the sign-in that is waiting.');
          return;
        }
        answered = true;
        // The person has decided. What is left has its own time limit.
        clearTimeout(timer);
        const code = answer.get('code');
        const result = !code
          ? Promise.reject(answer.get('error') === 'access_denied'
            ? loginError('LOGIN_DENIED', 'The sign-in was declined.', 'Run `sogni-agent login` again to approve it.')
            : loginError('LOGIN_FAILED', 'Sogni did not accept this sign-in.', 'Update sogni-agent, then run `sogni-agent login` again.'))
          : redeem(api, {
            grant_type: 'authorization_code', client_id: 'sogni-agent', code, code_verifier: verifier, redirect_uri: redirectUri, resource: api,
          }, fetchImpl);
        // The browser page reports what really happened, so save the key first.
        result.then(save).then(
          async () => { await reply(200, 'You’re signed in to Sogni', 'You can close this tab and go back to your agent or terminal.'); done(); },
          async error => { await reply(200, 'You’re not signed in', 'Go back to your agent or terminal to see why.'); reject(error); }
        );
      });
      onUrl(url.href);
    });
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

/** Where a link leads, even when its target does not exist yet. */
function realFile(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  let target;
  try {
    target = readlinkSync(path);
  } catch {
    return path;
  }
  return realFile(resolve(dirname(path), target));
}

/** The new file beside the old one, with every line but the old key. */
function writeDraft(path, key) {
  const file = realFile(path);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const kept = existsSync(file)
    ? readFileSync(file, 'utf8').split(/\r?\n/).filter(line => !/^\uFEFF?\s*(?:export\s+)?SOGNI_API_KEY\s*=/.test(line)).join('\n').trimEnd()
    : '';
  const draft = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(draft, `${kept ? `${kept}\n` : ''}SOGNI_API_KEY=${key}\n`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    rmSync(draft, { force: true });
    throw error;
  }
  return { file, draft };
}

/** Try the save before the browser opens: a key that cannot be saved would be created for nothing. */
export function prepareCredentialsFile(path) {
  try {
    rmSync(writeDraft(path, '').draft);
  } catch (error) {
    throw loginError('CREDENTIALS_UNWRITABLE', `Cannot save a key to ${path} (${error?.code || error}).`,
      'Fix that file or its folder, or set SOGNI_CREDENTIALS_PATH to a file you can write.');
  }
}

/** Put the key in the credentials file, keep its other lines, and never leave it half written. */
export function saveApiKey(path, key) {
  let draft;
  try {
    const written = writeDraft(path, key);
    draft = written.draft;
    renameSync(draft, written.file);
  } catch (error) {
    if (draft) rmSync(draft, { force: true });
    throw loginError('CREDENTIALS_UNWRITABLE', `Signed in, but could not save the key to ${path} (${error?.code || error}).`,
      `Revoke the unused "Sogni Creative Agent" key at ${KEYS_PAGE}. Then fix the file and run \`sogni-agent login --replace\`.`);
  }
}
