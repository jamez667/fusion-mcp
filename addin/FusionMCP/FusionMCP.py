"""Fusion add-in for fusion-mcp: runs Python sent by the MCP server (fusion_run, fusion_capture, fusion_export).

TCP on 127.0.0.1 (port FUSION_MCP_PORT, default 8766), request is Python source + NUL,
reply is the captured stdout/stderr (tracebacks included) + NUL. Fusion's API only works on
the main thread, so the socket thread queues each request and fires a custom event; the event
handler runs it on the main thread and hands the output back."""

import contextlib
import io
import os
import queue
import socket
import threading
import traceback

import adsk.core
import adsk.fusion

EVENT_ID = "fusionMcpRun"
DEFAULT_PORT = 8766
_handlers = []
_jobs = queue.Queue()
_server = None
_ns = {}


def _port():
    try:
        return int(os.environ.get("FUSION_MCP_PORT") or DEFAULT_PORT)
    except ValueError:
        return DEFAULT_PORT


def _design():
    return adsk.fusion.Design.cast(adsk.core.Application.get().activeProduct)


class _Run(adsk.core.CustomEventHandler):
    def notify(self, args):
        # One event can cover several queued requests, and a later event may find the queue empty
        while True:
            try:
                code, box, done = _jobs.get_nowait()
            except queue.Empty:
                return
            out = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                try:
                    exec(compile(code, "<fusion_run>", "exec"), _ns)
                except Exception:
                    traceback.print_exc()
            box["out"] = out.getvalue()
            done.set()


def _recv(conn):
    data = b""
    while not data.endswith(b"\0"):
        chunk = conn.recv(65536)
        if not chunk:
            return None
        data += chunk
    return data[:-1].decode("utf-8")


def _serve(srv):
    app = adsk.core.Application.get()
    while True:
        try:
            conn, _ = srv.accept()
        except OSError:
            return  # socket closed by stop()
        with conn:
            try:
                code = _recv(conn)
                if code is None:
                    continue
                box, done = {}, threading.Event()
                _jobs.put((code, box, done))
                app.fireCustomEvent(EVENT_ID, "")
                done.wait()
                conn.sendall(box.get("out", "").encode("utf-8") + b"\0")
            except OSError:
                pass  # client gave up


def run(context):
    global _server
    app = adsk.core.Application.get()
    ui = app.userInterface
    try:
        _ns.clear()
        _ns.update({"adsk": adsk, "app": app, "ui": ui, "design": _design})
        event = app.registerCustomEvent(EVENT_ID)
        h = _Run()
        event.add(h)
        _handlers.append(h)
        # No SO_REUSEADDR: a second Fusion must not take over the port
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.bind(("127.0.0.1", _port()))
        srv.listen(1)
        _server = srv
        threading.Thread(target=_serve, args=(srv,), daemon=True).start()
    except Exception:
        ui.messageBox("fusion-mcp add-in failed to start (another copy on the same port?):\n" + traceback.format_exc())


def stop(context):
    global _server
    app = adsk.core.Application.get()
    if _server:
        _server.close()
        _server = None
    app.unregisterCustomEvent(EVENT_ID)
    _handlers.clear()
