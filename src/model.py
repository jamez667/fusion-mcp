"""Sketch and solid helpers that fusion-mcp sends ahead of each modelling call.

Every function takes the tool's arguments as a dict (sizes in mm, angles in degrees) and returns
a JSON-able dict. Fusion's API works in cm, so values are divided by 10 on the way in and
multiplied on the way out. Everything lives in the active design's root component."""

import json
import math

import adsk.core
import adsk.fusion

_P = adsk.core.Point3D.create


def _cm(mm):
    return float(mm) / 10.0


def _mm(cm, nd=3):
    return round(cm * 10.0, nd)


def _design():
    d = design()
    if not d:
        raise RuntimeError("No active Fusion design. Call fusion_new_design or open one.")
    return d


def _root():
    return _design().rootComponent


def _sketch(name):
    s = _root().sketches.itemByName(name)
    if not s:
        names = [x.name for x in _root().sketches]
        raise RuntimeError("No sketch named %r. Sketches: %s" % (name, names))
    return s


_OPS = {
    "new": adsk.fusion.FeatureOperations.NewBodyFeatureOperation,
    "join": adsk.fusion.FeatureOperations.JoinFeatureOperation,
    "cut": adsk.fusion.FeatureOperations.CutFeatureOperation,
    "intersect": adsk.fusion.FeatureOperations.IntersectFeatureOperation,
}


def _profiles(sk, which):
    if not sk.profiles.count:
        raise RuntimeError("Sketch %r has no closed profiles." % sk.name)
    idx = list(range(sk.profiles.count)) if which is None else which
    col = adsk.core.ObjectCollection.create()
    for i in idx:
        if not 0 <= i < sk.profiles.count:
            raise RuntimeError("Profile %d out of range (sketch %r has %d)." % (i, sk.name, sk.profiles.count))
        col.add(sk.profiles.item(i))
    return col


def _box(bb):
    return {"min": [_mm(bb.minPoint.x), _mm(bb.minPoint.y), _mm(bb.minPoint.z)],
            "max": [_mm(bb.maxPoint.x), _mm(bb.maxPoint.y), _mm(bb.maxPoint.z)]}


def _body(b):
    return {"name": b.name, "volume_mm3": round(b.volume * 1000.0, 2), "bbox_mm": _box(b.boundingBox)}


def _sketch_info(sk):
    profs = []
    for i in range(sk.profiles.count):
        pr = sk.profiles.item(i)
        bb = pr.boundingBox  # sketch space
        profs.append({"index": i, "area_mm2": round(pr.areaProperties().area * 100.0, 2),
                      "min": [_mm(bb.minPoint.x), _mm(bb.minPoint.y)], "max": [_mm(bb.maxPoint.x), _mm(bb.maxPoint.y)]})
    return {"name": sk.name, "profiles": profs}


def new_design(a):
    doc = app.documents.add(adsk.core.DocumentTypes.FusionDesignDocumentType)
    d = design()
    d.designType = adsk.fusion.DesignTypes.ParametricDesignType
    d.fusionUnitsManager.distanceDisplayUnits = adsk.fusion.DistanceUnits.MillimeterDistanceUnits
    if a.get("name"):
        d.rootComponent.name = a["name"]
    return {"document": doc.name, "component": d.rootComponent.name}


def sketch(a):
    root = _root()
    planes = {"xy": root.xYConstructionPlane, "xz": root.xZConstructionPlane, "yz": root.yZConstructionPlane}
    plane = planes[a.get("plane", "xy")]
    if a.get("offset"):
        inp = root.constructionPlanes.createInput()
        inp.setByOffset(plane, adsk.core.ValueInput.createByReal(_cm(a["offset"])))
        plane = root.constructionPlanes.add(inp)
    sk = root.sketches.add(plane)
    if a.get("name"):
        sk.name = a["name"]
    lines = sk.sketchCurves.sketchLines
    for s in a["shapes"]:
        t = s["type"]
        if t == "rect":
            x, y, w, h = (_cm(s[k]) for k in ("x", "y", "w", "h"))
            if s.get("center"):
                lines.addCenterPointRectangle(_P(x, y, 0), _P(x + w / 2, y + h / 2, 0))
            else:
                lines.addTwoPointRectangle(_P(x, y, 0), _P(x + w, y + h, 0))
        elif t == "circle":
            sk.sketchCurves.sketchCircles.addByCenterRadius(_P(_cm(s["x"]), _cm(s["y"]), 0), _cm(s["d"]) / 2)
        elif t in ("polygon", "polyline"):
            pts = [_P(_cm(x), _cm(y), 0) for x, y in s["points"]]
            if len(pts) < 2:
                raise RuntimeError("%s needs at least 2 points" % t)
            first = prev = None
            for p in pts[1:]:
                ln = lines.addByTwoPoints(prev.endSketchPoint if prev else pts[0], p)
                first = first or ln
                prev = ln
            if t == "polygon":
                lines.addByTwoPoints(prev.endSketchPoint, first.startSketchPoint)
        elif t == "arc":
            # Centre, radius, start and sweep angle in degrees (counter-clockwise from +x)
            cx, cy, r = _cm(s["x"]), _cm(s["y"]), _cm(s["d"]) / 2
            a0 = math.radians(s.get("start", 0))
            sk.sketchCurves.sketchArcs.addByCenterStartSweep(
                _P(cx, cy, 0), _P(cx + r * math.cos(a0), cy + r * math.sin(a0), 0), math.radians(s["sweep"]))
        else:
            raise RuntimeError("Unknown shape type %r" % t)
    return _sketch_info(sk)


def extrude(a):
    root = _root()
    sk = _sketch(a["sketch"])
    feats = root.features.extrudeFeatures
    inp = feats.createInput(_profiles(sk, a.get("profiles")), _OPS[a.get("operation", "new")])
    dist = adsk.core.ValueInput.createByReal(_cm(a["distance"]))
    if a.get("symmetric"):
        inp.setSymmetricExtent(dist, True)
    else:
        inp.setDistanceExtent(False, dist)
    f = feats.add(inp)
    if a.get("name"):
        f.name = a["name"]
    return {"feature": f.name, "bodies": [_body(b) for b in f.bodies]}


def revolve(a):
    root = _root()
    sk = _sketch(a["sketch"])
    axes = {"x": root.xConstructionAxis, "y": root.yConstructionAxis, "z": root.zConstructionAxis}
    feats = root.features.revolveFeatures
    inp = feats.createInput(_profiles(sk, a.get("profiles")), axes[a["axis"]], _OPS[a.get("operation", "new")])
    inp.setAngleExtent(False, adsk.core.ValueInput.createByString("%s deg" % a.get("angle", 360)))
    f = feats.add(inp)
    if a.get("name"):
        f.name = a["name"]
    return {"feature": f.name, "bodies": [_body(b) for b in f.bodies]}


def info(a):
    d = _design()
    root = d.rootComponent
    return {
        "document": app.activeDocument.name,
        "sketches": [_sketch_info(s) for s in root.sketches],
        "bodies": [_body(b) for b in root.bRepBodies],
        "features": [f.name for f in root.features],
        "parameters": [{"name": p.name, "expression": p.expression} for p in d.userParameters],
    }
