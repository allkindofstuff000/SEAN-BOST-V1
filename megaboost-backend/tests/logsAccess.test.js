process.env.AUTH_SECRET = "logs-access-test-secret";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const User = require("../src/model/User");
const { AUTH_COOKIE_NAME, signAuthToken } = require("../src/utils/authToken");
const app = require("../src/app");

const LOGS_DIR = path.join(__dirname, "..", "logs");
const STEM = `logs-access-test-${process.pid}`;
const SECRET = "engine-diagnostics-content";

// One of each shape browserEngine.js writes: root screenshot, root JSON, nested HTML.
const FILES = [
  `${STEM}-login-filled.png`,
  `${STEM}-captcha.json`,
  `html/${STEM}/step.html`
];

const USERS = {
  admin: { _id: "admin", role: "admin", isActive: true },
  user: { _id: "user", role: "user", isActive: true },
  disabledAdmin: { _id: "disabledAdmin", role: "admin", isActive: false }
};

const originalFindById = User.findById;
let server;
let baseUrl;

function get(urlPath, userId) {
  const headers = userId
    ? { cookie: `${AUTH_COOKIE_NAME}=${signAuthToken({ sub: userId })}` }
    : {};
  return fetch(`${baseUrl}${urlPath}`, { headers });
}

test.before(async () => {
  User.findById = (id) => ({
    select: () => ({ lean: async () => USERS[id] || null })
  });

  for (const file of FILES) {
    const target = path.join(LOGS_DIR, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, SECRET);
  }

  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  User.findById = originalFindById;
  fs.rmSync(path.join(LOGS_DIR, "html", STEM), { recursive: true, force: true });
  for (const file of FILES) {
    fs.rmSync(path.join(LOGS_DIR, file), { force: true });
  }
  await new Promise((resolve) => server.close(resolve));
});

for (const file of FILES) {
  test(`anonymous request is rejected: ${path.extname(file)}`, async () => {
    const res = await get(`/logs/${file}`);
    assert.equal(res.status, 401);
    assert.ok(!(await res.text()).includes(SECRET));
  });

  test(`non-admin user is rejected: ${path.extname(file)}`, async () => {
    const res = await get(`/logs/${file}`, "user");
    assert.equal(res.status, 403);
    assert.ok(!(await res.text()).includes(SECRET));
  });

  test(`admin can open the file, and it is never cached: ${path.extname(file)}`, async () => {
    const res = await get(`/logs/${file}`, "admin");
    assert.equal(res.status, 200);
    assert.equal(await res.text(), SECRET);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  });
}

test("forged session and disabled admin are rejected", async () => {
  const forged = await fetch(`${baseUrl}/logs/${FILES[0]}`, {
    headers: { cookie: `${AUTH_COOKIE_NAME}=not-a-real-token` }
  });
  assert.equal(forged.status, 401);
  assert.equal((await get(`/logs/${FILES[0]}`, "disabledAdmin")).status, 403);
});

test("path variants do not get around the check", async () => {
  for (const variant of [
    `/LOGS/${FILES[0]}`,
    `//logs/${FILES[0]}`,
    `/%6cogs/${FILES[0]}`,
    `/assets/..%2flogs/${FILES[0]}`
  ]) {
    const body = await (await get(variant)).text();
    assert.ok(!body.includes(SECRET), variant);
  }
});

test("missing files do not fall through to the dashboard page", async () => {
  assert.equal((await get(`/logs/${STEM}-missing.png`)).status, 401);
  assert.equal((await get(`/logs/${STEM}-missing.png`, "admin")).status, 404);
});
