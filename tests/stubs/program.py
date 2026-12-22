#!/usr/bin/env python3
"""Stands in for `hc` and `herdr-app` in the tests (linked under both names, first on the PATH).

$STUB_DIR/state.json holds the terminals and spaces; every call is added to $STUB_DIR/calls.
"""
import json
import os
import sys

root = os.environ["STUB_DIR"]
me, args = os.path.basename(sys.argv[0]), [a for a in sys.argv[1:] if a != "--json"]
path = os.path.join(root, "state.json")
with open(path) as f:
    state = json.load(f)
with open(os.path.join(root, "calls"), "a") as f:
    f.write(json.dumps([me] + args) + "\n")


def save():
    with open(path, "w") as f:
        json.dump(state, f)


def out(x, code=0):
    print(json.dumps(x))
    sys.exit(code)


terms = state["terminals"]
if me == "hc" and args[0] == "ls":
    out({"machines": [], "terminals": [dict({"address": a}, **({"status": t["status"]["state"]} if t["status"] else {}))
                                            for a, t in terms.items() if t["state"] == "live"]})
if me == "hc" and args[0] == "get":
    if args[1] not in terms:
        out({"error": {"kind": "not_found", "message": 'no terminal "%s"' % args[1]}}, 3)
    out(dict(terms[args[1]], address=args[1]))
if me == "hc" and args[0] == "label":
    if state.get("label_fails"):
        out({"error": {"message": "label refused"}}, 1)
    key, value = args[2].split("=", 1)
    terms[args[1]]["labels"].pop(key, None)
    if value:
        terms[args[1]]["labels"][key] = value
    save()
    out({})
if me == "herdr-app" and args[0] == "ls":
    out({"spaces": state["spaces"]})
if me == "herdr-app" and args[:2] == ["do", "tab.new"]:
    if state.get("tab_fails"):
        out({"error": "no such space"}, 1)
    if state.get("tab_silent"):
        out({})
    call = json.loads(args[2])
    terms["t99"] = {"state": "live", "labels": {"herdr.space": call["space"]}, "status": None, "title": ""}
    save()
    out({"space": call["space"], "tab": "tb1", "terminal": "t99"})
out({"error": "stub: unexpected %s" % args}, 1)
