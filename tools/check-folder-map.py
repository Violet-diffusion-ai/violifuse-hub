"""Build or check shared/model-folder-map.json against the VioletComfy OS pack's library.py (the source of truth).

  python tools/check-folder-map.py          check: exit 1 and say what differs if the JSON is out of date
  python tools/check-folder-map.py --write  regenerate the JSON from library.py

library.py is read as text and only its two tables are evaluated, so nothing from ComfyUI is imported.
"""
import ast, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "shared", "model-folder-map.json")
SRC = os.environ.get("VIOLET_LIBRARY_PY") or os.path.join(HERE, "..", "..", "solar-vd", "packs", "comfyviolet-solar-violet", "library.py")


def tables():
    tree = ast.parse(open(SRC, encoding="utf-8").read())
    ns = {"os": os}
    for node in tree.body:
        targets = [t.id for t in getattr(node, "targets", []) if isinstance(t, ast.Name)]
        is_update = isinstance(node, ast.Expr) and isinstance(node.value, ast.Call) and getattr(node.value.func, "attr", "") == "update" \
            and getattr(getattr(node.value.func, "value", None), "id", "") == "COMFY"
        if "STABILITY" in targets or "COMFY" in targets or is_update:
            exec(compile(ast.Module([node], []), SRC, "exec"), ns)
    norm = lambda t: {k: [n.replace("\\", "/") for n in v] for k, v in t.items()}
    return {"_source": "solar-vd/packs/comfyviolet-solar-violet/library.py (STABILITY and COMFY). Do not edit by hand; run tools/check-folder-map.py --write.",
            "stability": norm(ns["STABILITY"]), "comfy": norm(ns["COMFY"])}


want = tables()
if "--write" in sys.argv:
    json.dump(want, open(OUT, "w", encoding="utf-8", newline="\n"), indent=1, sort_keys=False); print("wrote", OUT, "-", len(want["stability"]), "folder keys")
else:
    have = json.load(open(OUT, encoding="utf-8")) if os.path.exists(OUT) else {}
    bad = [k for k in ("stability", "comfy") if have.get(k) != want[k]]
    if bad:
        print("out of date:", ", ".join(bad), "- run: python tools/check-folder-map.py --write"); sys.exit(1)
    print("ok: shared/model-folder-map.json matches library.py")
