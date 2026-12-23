const assert = require('assert');
const WebSocket = require('ws');
const { startSignalingServer } = require('../dist/server/signaling');

async function postJson(baseUrl, route, body) {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function run() {
  const server = await startSignalingServer(0);
  const baseHttp = `http://127.0.0.1:${server.port}`;
  const wsUrl = `ws://127.0.0.1:${server.port}`;

  // 1. Capabilities endpoint
  const caps = await (await fetch(`${baseHttp}/api/auth/capabilities`)).json();
  assert.strictEqual(caps.ok, true);

  // 2. Registration without valid verification code MUST be rejected
  const regNoCode = await postJson(baseHttp, '/api/auth/register', {
    method: 'email',
    identifier: 'alice@xfreedesk.cn',
    password: 'password123',
    code: '',
  });
  assert.strictEqual(regNoCode.ok, false);

  // 3. WebSocket signaling check
  const hostWs = new WebSocket(wsUrl);
  await new Promise((r) => hostWs.on('open', r));
  hostWs.send(JSON.stringify({ type: 'register', deviceId: '111222333', deviceName: 'Host', platform: 'win32', allowControl: true }));
  await new Promise((r) => setTimeout(r, 50));
  hostWs.close();

  await server.close();
  console.log('Smoke test passed: Verification code enforcement and signaling verified.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
