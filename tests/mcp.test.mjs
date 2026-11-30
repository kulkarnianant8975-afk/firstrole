import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMCP} from '../server/mcp.mjs';
const request=(method,params={},id=1)=>new Request('https://firstrole.test/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
test('MCP discovery lists the daily worker with no credentials', async()=>{
  const discovery=await (await handleMCP(request('server/discover'),{})).json();
  assert.deepEqual(discovery.result.supportedVersions,['2026-07-28']);
  const list=await (await handleMCP(request('tools/list'),{})).json();
  assert.equal(list.result.tools[0].name,'advance_daily_search');
});
test('MCP worker denies a student or missing identity before any database operation',async()=>{
  const r=await (await handleMCP(request('tools/call',{name:'advance_daily_search'}),{})).json();
  assert.equal(r.result.isError,true);
  assert.match(r.result.content[0].text,/staff access/);
});
test('MCP malformed JSON has a protocol error',async()=>{
  const r=await (await handleMCP(new Request('https://firstrole.test/mcp',{method:'POST',body:'{'}),{})).json();
  assert.equal(r.error.code,-32700);
});
