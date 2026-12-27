import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMCP } from '../server/mcp.mjs';

const KEY = 'k'.repeat(40);
const request = (method, params = {}, { id = 1, path = '/mcp', key = KEY } = {}) =>
  new Request('https://firstrole.test' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, params }),
  });
const env = { FIRSTROLE_MCP_TOKEN: KEY };

test('MCP refuses callers without the agent key', async () => {
  const r = await handleMCP(request('tools/list', {}, { key: null }), env);
  assert.equal(r.status, 401);
  assert.equal((await handleMCP(request('tools/list', {}, { key: 'wrong'.repeat(10) }), env)).status, 401);
  // A short configured key never authorises anything.
  assert.equal((await handleMCP(request('tools/list', {}, { key: 'short' }), { FIRSTROLE_MCP_TOKEN: 'short' })).status, 401);
});

test('MCP handshake, tool list and key in the address', async () => {
  const init = await (await handleMCP(request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }), env)).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, '1st-role');
  assert.equal((await handleMCP(request('notifications/initialized', {}, { id: null }), env)).status, 202);
  const list = await (await handleMCP(request('tools/list', {}, { path: '/mcp/' + KEY, key: null }), env)).json();
  assert.deepEqual(list.result.tools.map((t) => t.name),
    ['get_brief', 'submit_job', 'read_page', 'list_jobs', 'remove_job', 'confirm_full_time', 'confirm_employer', 'add_companies', 'report_lead', 'publish_linkedin_job', 'advance_daily_search']);
  assert.equal((await handleMCP(new Request('https://firstrole.test/mcp', { method: 'GET' }), env)).status, 405);
});

test('MCP malformed JSON has a protocol error', async () => {
  const r = await handleMCP(new Request('https://firstrole.test/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + KEY }, body: '{' }), env);
  assert.equal((await r.json()).error.code, -32700);
});
