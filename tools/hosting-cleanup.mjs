// Delete old Firebase Hosting versions, keeping the newest ones for rollback.
// Each retained version stores a full copy of web/dist (~930 MB of immutable
// tiles), and hosting storage billing does not dedupe identical files across
// versions — every deploy adds ~1 GB until pruned.
//
// Usage:
//   node tools/hosting-cleanup.mjs <project> [keep=2]
//
// Auth: $GOOGLE_ACCESS_TOKEN if set, else the service account JSON pointed to
// by $GOOGLE_APPLICATION_CREDENTIALS (JWT bearer flow, no dependencies).
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const [project, keepArg] = process.argv.slice(2);
const keep = Number(keepArg ?? 2);
if (!project) {
  console.error('usage: node tools/hosting-cleanup.mjs <project> [keep]');
  process.exit(1);
}
const site = project; // site ids match project ids (river-planner, ygarapp)
const base = `https://firebasehosting.googleapis.com/v1beta1/projects/${project}/sites/${site}`;

async function accessToken() {
  if (process.env.GOOGLE_ACCESS_TOKEN) return process.env.GOOGLE_ACCESS_TOKEN;
  const sa = JSON.parse(await readFile(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
  const now = Math.floor(Date.now() / 1000);
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  const jwt = `${unsigned}.${signer.sign(sa.private_key, 'base64url')}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`token: ${res.status} ${JSON.stringify(body)}`);
  return body.access_token;
}

const token = await accessToken();
const call = async (url, method = 'GET') => {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'x-goog-user-project': project },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body;
};

// Never delete the version currently served by the live channel.
const { releases } = await call(`${base}/releases?pageSize=10`);
const live = (releases ?? []).find(r => r.type === 'DEPLOYED')?.version?.name;

const versions = [];
for await (const page of pages(`${base}/versions`)) {
  versions.push(...(page.versions ?? []).filter(v => v.status !== 'DELETED'));
}
versions.sort((a, b) => b.createTime.localeCompare(a.createTime));

const keepSet = new Set(versions.filter(v => v.status === 'FINALIZED').slice(0, keep).map(v => v.name));
if (live) keepSet.add(live);
const stale = versions.filter(v => !keepSet.has(v.name));
console.log(`${versions.length} versions, keeping ${keepSet.size}, deleting ${stale.length}`);
for (const version of stale) {
  await call(`https://firebasehosting.googleapis.com/v1beta1/${version.name}`, 'DELETE');
  console.log(`deleted ${version.name.split('/').pop()} ${version.status} ${version.createTime}`);
}

async function* pages(url) {
  while (url) {
    const page = await call(url);
    yield page;
    url = page.nextPageToken ? `${url.split('?')[0]}?pageToken=${page.nextPageToken}&pageSize=100` : null;
  }
}
