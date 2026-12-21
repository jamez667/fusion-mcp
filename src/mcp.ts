#!/usr/bin/env node
// MCP server over stdio (newline-delimited JSON-RPC).
import readline from 'node:readline';
import { fusionTools, loadConfig, type Tool } from './fusion.ts';
import { modelTools } from './model.ts';

const cfg = loadConfig();
const tools: Tool[] = [...modelTools(cfg), ...fusionTools(cfg)];
const PROTOCOL = '2025-06-18';
const VERSION = '0.1.0';

async function callTool(name: string, args: Record<string, any> = {}) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown tool: ${name}`);
  const known = Object.keys(tool.inputSchema.properties);
  const extra = Object.keys(args).filter((k) => !known.includes(k));
  if (extra.length) throw new Error(`unknown argument(s) ${extra.join(', ')}; valid: ${known.join(', ') || 'none'}`);
  const missing = (tool.inputSchema.required ?? []).filter((k) => args[k] === undefined);
  if (missing.length) throw new Error(`missing argument(s): ${missing.join(', ')}`);
  const r = await tool.run(args);
  const content: any[] = [];
  if (r.data !== undefined) content.push({ type: 'text', text: typeof r.data === 'string' ? r.data : JSON.stringify(r.data, null, 1) });
  for (const img of r.images ?? []) content.push({ type: 'image', data: img.data.toString('base64'), mimeType: img.mimeType });
  return content.length ? content : [{ type: 'text', text: 'ok' }];
}

async function handle(msg: any): Promise<any | null> {
  const { id, method, params } = msg;
  const reply = (result: any) => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params?.protocolVersion ?? PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'fusion', version: VERSION },
        instructions:
          'Drives Autodesk Fusion through the FusionMCP add-in. Sizes are mm. Typical loop: fusion_new_design, fusion_sketch, ' +
          'fusion_extrude / fusion_revolve, fusion_capture to look at it, fusion_export for 3MF/STL. fusion_run runs raw Python ' +
          '(API units are cm) for anything the structured tools do not cover. Never close, save over or delete the user\'s documents without asking.',
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call':
      try {
        return reply({ content: await callTool(params.name, params.arguments) });
      } catch (e: any) {
        return reply({ content: [{ type: 'text', text: String(e?.message ?? e) }], isError: true });
      }
    default:
      if (id === undefined) return null; // notification
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } };
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let out;
  try {
    const body = JSON.parse(line);
    out = Array.isArray(body) ? (await Promise.all(body.map(handle))).filter(Boolean) : await handle(body);
  } catch {
    out = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } };
  }
  if (out !== null && !(Array.isArray(out) && !out.length)) process.stdout.write(JSON.stringify(out) + '\n');
});
