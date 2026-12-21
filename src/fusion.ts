// Fusion tools. Talks to the FusionMCP add-in (addin/FusionMCP) on 127.0.0.1:
// request is Python source + NUL, reply is the captured stdout/stderr + NUL.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export interface Config {
  port: number;
  export_dir: string;
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, any>; required?: string[] };
  run(args: Record<string, any>): Promise<{ data?: unknown; images?: { data: Buffer; mimeType: string }[] }>;
}

export function loadConfig(env = process.env): Config {
  return {
    port: Number(env.FUSION_MCP_PORT) || 8766,
    export_dir: env.FUSION_MCP_EXPORT_DIR || path.join(os.homedir(), 'fusion-mcp', 'exports'),
  };
}

const NOT_RUNNING = 'Fusion add-in not running: start Fusion and enable the FusionMCP add-in (Shift+S > Add-Ins).';

export function fusionExec(port: number, code: string, timeoutMs = 600_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const sock = net.createConnection({ host: '127.0.0.1', port });
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => sock.write(Buffer.concat([Buffer.from(code, 'utf8'), Buffer.from([0])])));
    sock.on('data', (d) => {
      chunks.push(d);
      if (d.at(-1) !== 0) return;
      const buf = Buffer.concat(chunks);
      sock.end();
      resolve(buf.subarray(0, -1).toString('utf8'));
    });
    sock.on('timeout', () => {
      sock.destroy();
      reject(new Error(`Fusion did not answer within ${timeoutMs / 1000}s (busy, or a dialog is open).`));
    });
    sock.on('error', (e: any) => reject(e.code === 'ECONNREFUSED' ? new Error(NOT_RUNNING) : e));
    sock.on('close', () => reject(new Error('Fusion bridge closed the connection without answering.')));
  });
}

const VIEWS: Record<string, string> = {
  iso: 'IsoTopRightViewOrientation', front: 'FrontViewOrientation', back: 'BackViewOrientation',
  left: 'LeftViewOrientation', right: 'RightViewOrientation', top: 'TopViewOrientation', bottom: 'BottomViewOrientation',
};

const py = (s: string) => JSON.stringify(s); // a JSON string is a valid Python string literal

export function fusionTools(cfg: Config): Tool[] {
  const run = (code: string) => fusionExec(cfg.port, code);
  return [
    {
      name: 'fusion_run',
      description: 'Run Python inside Fusion (main thread) and return its printed output or traceback. Globals persist between calls: adsk, app, ui, design() (active adsk.fusion.Design or None). Internal units are cm. Never close, save over or delete the user\'s documents without asking.',
      inputSchema: { type: 'object', properties: { code: { type: 'string', description: 'Python source. print() what you want back.' } }, required: ['code'] },
      run: async (a) => ({ data: (await run(a.code)) || '(no output)' }),
    },
    {
      name: 'fusion_run_file',
      description: 'Run a local .py file inside Fusion, like fusion_run. For longer builds kept on disk.',
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path to a .py file.' } }, required: ['path'] },
      run: async (a) => ({ data: (await run(fs.readFileSync(a.path, 'utf8'))) || '(no output)' }),
    },
    {
      name: 'fusion_capture',
      description: 'Picture of the active Fusion design: sets the view, fits it to the window, returns a PNG.',
      inputSchema: {
        type: 'object',
        properties: {
          view: { type: 'string', enum: Object.keys(VIEWS), description: 'Default iso (top-right isometric).' },
          width: { type: 'number', description: 'Pixels, default 1200.' },
          height: { type: 'number', description: 'Pixels, default 900.' },
        },
      },
      run: async (a) => {
        const view = VIEWS[a.view ?? 'iso'];
        if (!view) throw new Error(`view must be one of ${Object.keys(VIEWS).join(', ')}`);
        const file = path.join(os.tmpdir(), `fusion-capture-${process.pid}-${Date.now()}.png`);
        const out = await run([
          'vp = app.activeViewport',
          'cam = vp.camera',
          'cam.isSmoothTransition = False',
          `cam.viewOrientation = adsk.core.ViewOrientations.${view}`,
          'cam.isFitView = True',
          'vp.camera = cam',
          'vp.fit()',
          'adsk.doEvents()',
          `print("saved" if vp.saveAsImageFile(${py(file)}, ${Math.round(a.width ?? 1200)}, ${Math.round(a.height ?? 900)}) else "save failed")`,
        ].join('\n'));
        if (!fs.existsSync(file)) throw new Error(`capture failed:\n${out}`);
        const data = fs.readFileSync(file);
        fs.rmSync(file, { force: true });
        return { images: [{ data, mimeType: 'image/png' }] };
      },
    },
    {
      name: 'fusion_export',
      description: 'Export the active Fusion design (or the selected bodies/components) as 3MF or STL. Returns the file paths.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'File name without extension. Default: the document name.' },
          format: { type: 'string', enum: ['3mf', 'stl'], description: 'Default 3mf.' },
          dir: { type: 'string', description: 'Output folder. Default FUSION_MCP_EXPORT_DIR (~/fusion-mcp/exports).' },
        },
      },
      run: async (a) => {
        const fmt = a.format ?? '3mf';
        if (fmt !== '3mf' && fmt !== 'stl') throw new Error('format must be 3mf or stl');
        const out = await run(`
import json, os, re
d = design()
if not d:
    raise RuntimeError("No active design")
safe = lambda s: re.sub(r"[^\\w.-]+", "_", s).strip("_") or "model"
inbox = ${py(a.dir ?? cfg.export_dir)}
os.makedirs(inbox, exist_ok=True)
targets = [ui.activeSelections.item(i).entity for i in range(ui.activeSelections.count)]
targets = [t for t in targets if isinstance(t, (adsk.fusion.BRepBody, adsk.fusion.Occurrence))] or [d.rootComponent]
base = safe(${a.name ? py(a.name) : 'app.activeDocument.name.split(" v")[0]'})
paths = []
for t in targets:
    suffix = "" if len(targets) == 1 else "_" + safe(t.name)
    p = os.path.join(inbox, base + suffix + ".${fmt}")
    em = d.exportManager
    opts = em.create${fmt === '3mf' ? 'C3MF' : 'STL'}ExportOptions(t, p)
    opts.meshRefinement = adsk.fusion.MeshRefinementSettings.MeshRefinementHigh
    em.execute(opts)
    paths.append(p)
print(json.dumps(paths))`);
        let paths: string[];
        try {
          paths = JSON.parse(out.trim().split('\n').at(-1) ?? '');
        } catch {
          throw new Error(`export failed:\n${out}`);
        }
        return { data: { exported: paths } };
      },
    },
  ];
}
