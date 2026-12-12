// Thin client for the Rootscape REST API (see README.md).
const BASE = '/api';

const tokenKey = 'rootscape:token';
const getToken = () => { try { return localStorage.getItem(tokenKey) || ''; } catch { return ''; } };

async function req(path, opts = {}, retried = false) {
  const headers = { ...(opts.headers || {}) };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { ...opts, headers });
  if (res.status === 401 && !retried) {
    // server started with API_TOKEN: ask once and remember it in this browser
    const t = window.prompt('This Rootscape server needs an API token:');
    if (t) {
      try { localStorage.setItem(tokenKey, t.trim()); } catch { /* ignore */ }
      return req(path, opts, true);
    }
  }
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch { /* not json */ }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return res;
}

const enc = encodeURIComponent;

export async function listFiles() {
  const res = await req('/files');
  if (!(res.headers.get('content-type') || '').includes('json')) throw new Error('No API');
  return (await res.json()).files;
}

export async function getFile(name) {
  const res = await req(`/files/${enc(name)}`);
  return { text: await res.text(), etag: res.headers.get('etag') };
}

export async function putFile(name, text, etag) {
  const headers = { 'content-type': 'text/plain; charset=utf-8' };
  if (etag) headers['if-match'] = etag;
  const res = await req(`/files/${enc(name)}`, { method: 'PUT', headers, body: text });
  return res.json();
}

export async function getLayout(name) {
  const res = await req(`/files/${enc(name)}/layout`);
  return res.json();
}

export async function putLayout(name, json) {
  await req(`/files/${enc(name)}/layout`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
}
