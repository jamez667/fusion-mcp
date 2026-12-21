# fusion-mcp

An MCP server that lets an AI agent (Claude Code or any MCP client) model in **Autodesk Fusion**:
sketch, extrude, revolve, look at the result and export it for printing.

It has two halves:

- **`addin/FusionMCP`**: a small Fusion add-in. It listens on `127.0.0.1:8766` and runs the Python it receives on
  Fusion's main thread. The request is Python source + NUL; the reply is the captured stdout/stderr (tracebacks included) + NUL.
- **`src/mcp.ts`**: the MCP server (stdio, no dependencies). It turns tool calls into Python for the add-in.

## Tools

Sizes are mm and angles are degrees.

| Tool | What it does |
|---|---|
| `fusion_new_design` | New empty parametric design (mm), made active. Other documents are left alone. |
| `fusion_sketch` | Sketch on `xy`/`xz`/`yz` (optional offset) with `rect`, `circle`, `polygon`, `polyline` and `arc` shapes. Returns the closed profiles (index, area, box). |
| `fusion_extrude` | Extrude a sketch's profiles (all of them, or by index): `new`/`join`/`cut`/`intersect`, one side or symmetric. Returns the bodies' volume and box. |
| `fusion_revolve` | Revolve profiles around the x/y/z axis. |
| `fusion_info` | Sketches and profiles, bodies, features and user parameters of the active design. |
| `fusion_capture` | PNG of the design from `iso`/`front`/`back`/`left`/`right`/`top`/`bottom`, fitted to the view. |
| `fusion_export` | 3MF or STL of the design, or of the selected bodies/components. |
| `fusion_run` / `fusion_run_file` | Raw Python inside Fusion, for anything else. Globals persist between calls: `adsk`, `app`, `ui`, `design()`. API units are cm. |

Example: a 40 x 30 x 5 mm plate with a 10 mm hole

```
fusion_new_design {}
fusion_sketch  {"name": "base", "shapes": [{"type": "rect", "x": 0, "y": 0, "w": 40, "h": 30, "center": true},
                                           {"type": "circle", "x": 0, "y": 0, "d": 10}]}
  -> two profiles, the ring (1121 mm²) and the disc (78.5 mm²); pick by area
fusion_extrude {"sketch": "base", "distance": 5, "profiles": [<ring index>]}
fusion_capture {"view": "iso"}
fusion_export  {"name": "plate", "format": "stl"}
```

Unknown arguments are rejected with the list of valid ones, so a typo fails instead of being silently ignored.

## Install

Needs Node 24+ (it runs the TypeScript directly) and Fusion on Windows or macOS.

1. **Add-in:** link or copy `addin/FusionMCP` into Fusion's add-ins folder:
   - Windows: `%APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns`
     (`mklink /J "%APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionMCP" "<path-to>\fusion-mcp\addin\FusionMCP"`)
   - macOS: `~/Library/Application Support/Autodesk/Autodesk Fusion 360/API/AddIns`

   Restart Fusion, or start it from **Utilities > Add-Ins (Shift+S)**. It runs on startup after that.
2. **MCP server:**
   ```
   claude mcp add --scope user fusion -- node "<path-to>/fusion-mcp/src/mcp.ts"
   ```

## Settings (environment variables)

| Variable | Default | Used by |
|---|---|---|
| `FUSION_MCP_PORT` | `8766` | add-in and server (set it for both) |
| `FUSION_MCP_EXPORT_DIR` | `~/fusion-mcp/exports` | `fusion_export` (a `dir` argument overrides it) |

Only one add-in can hold a port. If Fusion shows "failed to start (another copy on the same port?)", another
bridge already holds the port: change it or disable the other add-in.

## Safety

The add-in runs any Python it is sent, with your user's rights. It only listens on 127.0.0.1, so nothing off
the machine can reach it, but every local process can. Only run it on a machine you trust.
The server tells the agent never to close, save over or delete your documents without asking.

## Tests

`npm test`: wire protocol against a fake add-in, code generation, and the MCP tool list and argument check.
