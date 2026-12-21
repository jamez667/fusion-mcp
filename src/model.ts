// Structured sketch and solid tools. Each call sends model.py plus one function call to the add-in
// and reads back the JSON it prints. Sizes are mm, angles degrees.
import fs from 'node:fs';
import { fusionExec, type Config, type Tool } from './fusion.ts';

const HELPERS = fs.readFileSync(new URL('./model.py', import.meta.url), 'utf8');
const MARK = '@@fusion-mcp@@';

/** The Python sent for one call: helpers, then fn(args) printed as JSON after a marker line. */
export function modelCode(fn: string, args: Record<string, any>): string {
  return `${HELPERS}\nprint(${JSON.stringify(MARK)} + json.dumps(${fn}(json.loads(${JSON.stringify(JSON.stringify(args))}))))\n`;
}

/** The JSON after the marker, or an error carrying the whole output (tracebacks). */
export function parseResult(out: string): unknown {
  const at = out.lastIndexOf(MARK);
  if (at < 0) throw new Error(out.trim() || 'Fusion returned nothing');
  return JSON.parse(out.slice(at + MARK.length).trim());
}

const num = { type: 'number' };
const OPERATION = { type: 'string', enum: ['new', 'join', 'cut', 'intersect'], description: 'Default new (a new body).' };
const PROFILES = { type: 'array', items: { type: 'integer' }, description: 'Profile indexes from the sketch result. Default all.' };

const SHAPE = {
  type: 'object',
  description:
    'rect {x,y,w,h, center?} (x,y = corner, or centre when center is true); circle {x,y,d}; ' +
    'polygon {points:[[x,y],...]} (closed); polyline {points} (open); arc {x,y,d,start?,sweep} (degrees, CCW from +x).',
  properties: {
    type: { type: 'string', enum: ['rect', 'circle', 'polygon', 'polyline', 'arc'] },
    x: num, y: num, w: num, h: num, d: num, start: num, sweep: num,
    center: { type: 'boolean' },
    points: { type: 'array', items: { type: 'array', items: num, minItems: 2, maxItems: 2 } },
  },
  required: ['type'],
};

export function modelTools(cfg: Config): Tool[] {
  const call = async (fn: string, args: Record<string, any>) => ({ data: parseResult(await fusionExec(cfg.port, modelCode(fn, args))) });
  return [
    {
      name: 'fusion_new_design',
      description: 'Open a new, empty parametric design (mm display units) and make it active. Other open documents are left alone.',
      inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Root component name.' } } },
      run: (a) => call('new_design', a),
    },
    {
      name: 'fusion_sketch',
      description:
        'Add a sketch on a base plane (optionally offset) and draw shapes in it. Coordinates are mm in the sketch\'s own 2D frame. ' +
        'Returns the closed profiles (index, area, 2D box) to pick from in fusion_extrude/fusion_revolve; a circle inside a rect gives two profiles (the ring and the disc).',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Sketch name, used by extrude/revolve. Default Sketch<N>.' },
          plane: { type: 'string', enum: ['xy', 'xz', 'yz'], description: 'Default xy.' },
          offset: { type: 'number', description: 'mm along the plane normal.' },
          shapes: { type: 'array', items: SHAPE, minItems: 1 },
        },
        required: ['shapes'],
      },
      run: (a) => call('sketch', a),
    },
    {
      name: 'fusion_extrude',
      description: 'Extrude sketch profiles. Returns the feature and its bodies (volume, box in mm).',
      inputSchema: {
        type: 'object',
        properties: {
          sketch: { type: 'string' },
          distance: { type: 'number', description: 'mm. Negative goes the other way.' },
          profiles: PROFILES,
          operation: OPERATION,
          symmetric: { type: 'boolean', description: 'Extend distance/2 each side.' },
          name: { type: 'string', description: 'Feature name.' },
        },
        required: ['sketch', 'distance'],
      },
      run: (a) => call('extrude', a),
    },
    {
      name: 'fusion_revolve',
      description: 'Revolve sketch profiles around a base axis. Returns the feature and its bodies.',
      inputSchema: {
        type: 'object',
        properties: {
          sketch: { type: 'string' },
          axis: { type: 'string', enum: ['x', 'y', 'z'] },
          angle: { type: 'number', description: 'Degrees, default 360.' },
          profiles: PROFILES,
          operation: OPERATION,
          name: { type: 'string', description: 'Feature name.' },
        },
        required: ['sketch', 'axis'],
      },
      run: (a) => call('revolve', a),
    },
    {
      name: 'fusion_info',
      description: 'The active design: sketches with their profiles, bodies (volume, box in mm), features and user parameters.',
      inputSchema: { type: 'object', properties: {} },
      run: (a) => call('info', a),
    },
  ];
}
