import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { modelCode, parseResult } from '../src/model.ts';

test('modelCode: helpers, then the call with its args as a JSON literal', () => {
  const code = modelCode('extrude', { sketch: 'Base "1"', distance: 5 });
  assert.match(code, /def extrude\(a\):/);
  assert.ok(code.trimEnd().endsWith(`json.dumps(extrude(json.loads("{\\"sketch\\":\\"Base \\\\\\"1\\\\\\"\\",\\"distance\\":5}"))))`));
});

test('parseResult: JSON after the marker, or the raw output as the error', () => {
  assert.deepEqual(parseResult('warning\n@@fusion-mcp@@{"feature":"Extrude1"}\n'), { feature: 'Extrude1' });
  assert.throws(() => parseResult('Traceback ...\nRuntimeError: No sketch named "x"'), /No sketch named/);
});

test('mcp: lists tools and rejects unknown arguments', async () => {
  const p = spawn(process.execPath, ['src/mcp.ts'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines: any[] = [];
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) lines.push(JSON.parse(buf.slice(0, i)));
  });
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fusion_extrude', arguments: { sketch: 's', distance: 1, depth: 2 } } }) + '\n');
  while (lines.length < 2) await new Promise((r) => setTimeout(r, 20));
  p.kill();
  const names = lines.find((l) => l.id === 1).result.tools.map((t: any) => t.name);
  assert.deepEqual(names, ['fusion_new_design', 'fusion_sketch', 'fusion_extrude', 'fusion_revolve', 'fusion_info', 'fusion_run', 'fusion_run_file', 'fusion_capture', 'fusion_export']);
  const err = lines.find((l) => l.id === 2).result;
  assert.equal(err.isError, true);
  assert.match(err.content[0].text, /unknown argument\(s\) depth/);
});
