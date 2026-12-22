#!/usr/bin/env python3
"""Tests for the corral command and the board's store. Run: python3 -m unittest discover tests

Everything happens in a temporary HERDR_APP_HOME, with stubs for hc and herdr-app first on the PATH: no real
board, terminal or window is touched. The parts that run the board's own JavaScript need node.
"""
import collections
import concurrent.futures
import contextlib
import datetime
import io
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
PACKAGE = os.path.join(os.path.dirname(HERE), "corral-board")
CLI = os.path.join(PACKAGE, "bin", "corral")
NODE = shutil.which("node")
# The system's own Python is the oldest one the command promises to run on.
PYTHON = "/usr/bin/python3" if os.path.exists("/usr/bin/python3") else sys.executable


# ---- several tests at once: most of the time is spent waiting for programs ----

AT_ONCE = 6


def alone(fn):
    """For a test that changes this process (the environment, a module) or measures time closely."""
    fn.alone = True
    return fn


class AtOnce(unittest.TestSuite):
    """Runs its tests in threads, each in its own temporary home; those marked `alone` first, one by one."""

    def run(self, result, debug=False):
        tests = [t for t in flat(self)]
        single = [t for t in tests if getattr(getattr(t, t._testMethodName, None), "alone", False)]
        lock = threading.Lock()

        def one(t):
            if result.shouldStop:
                return
            own = unittest.TestResult()
            own.failfast = False
            t.run(own)
            with lock:
                result.startTest(t)
                for x, text in own.failures:
                    result.failures.append((x, text))
                for x, text in own.errors:
                    result.errors.append((x, text))
                for x, why in own.skipped:
                    result.addSkip(x, why)
                if own.failures or own.errors:
                    result.stream.write("F")
                    result.stream.flush()
                    if result.failfast:
                        result.stop()
                elif not own.skipped:
                    result.addSuccess(t)
                result.stopTest(t)
        for t in single:
            one(t)
        with concurrent.futures.ThreadPoolExecutor(AT_ONCE) as pool:
            list(pool.map(one, [t for t in tests if t not in single]))
        return result


def flat(suite):
    for t in suite:
        if isinstance(t, unittest.TestSuite):
            yield from flat(t)
        else:
            yield t


def load_tests(_loader, tests, _pattern):
    return AtOnce(flat(tests))


def load_cli():
    """The command as a module, for what is tested in this process."""
    cli = types.ModuleType("corral_cli")
    with open(CLI, encoding="utf-8") as f:
        exec(compile(f.read(), CLI, "exec"), cli.__dict__)
    return cli


def task(ident, title, column="todo", **more):
    return {"id": ident, "title": title, "notes": "", "column": column, "space": None, "created": 1, "updated": 1, "agents": [], **more}


def term(app="claude-code", state="live", title="Working on it", **labels):
    return {"state": state, "name": None, "title": title, "cwd": "/work", "status": {"app": app, "state": "idle"} if app else None,
            "labels": {k.replace("_", "."): v for k, v in labels.items()}}


class Case(unittest.TestCase):
    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp(prefix="corral-test-"))
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.dir = os.path.join(self.root, "home", "corral")
        self.bin = os.path.join(self.root, "bin")
        self.stub = os.path.join(self.root, "stub")
        for d in (self.dir, self.bin, self.stub):
            os.makedirs(d)
        for name in ("hc", "herdr-app"):
            os.symlink(os.path.join(HERE, "stubs", "program.py"), os.path.join(self.bin, name))
        self.file = os.path.join(self.dir, "board.json")
        self.lock = os.path.join(self.dir, "board.lock")
        self.env = {**os.environ, "HERDR_APP_HOME": os.path.join(self.root, "home"), "STUB_DIR": self.stub,
                    "PATH": self.bin + os.pathsep + os.environ["PATH"], "HC_TERMINAL_ID": "t4",
                    "HOME": self.root}  # where Claude's transcripts are looked for
        self.world(terminals={
            "t4": term(corral_task="t-1", herdr_space="sp1"), "t5": term("codex", title="", where="web / fix"),
            "t6": term(None), "t7": term(state="exited"),
        }, spaces=[{"id": "sp1", "name": "web", "machine": None, "folder": "/made/here", "tabs": [{"terminals": [{"terminal": "t4"}]}]},
                   {"id": "sp2", "name": "api", "machine": None, "folder": "/api", "tabs": []}])
        self.board(tasks=[
            task("t-1", "Fix login", agents=[{"address": "t4", "app": "claude-code", "name": "Fix login", "session": "s1"}, {"address": "t1", "name": "old"}]),
            task("t-2", "Fix logout", "doing"), task("t-3", "Write docs", "doing", notes="first"),
        ])

    def world(self, **state):
        self.state = state
        with open(os.path.join(self.stub, "state.json"), "w") as f:
            json.dump(state, f)

    def board(self, **parts):
        b = {"schema": 1, "columns": [{"id": "todo", "name": "To do"}, {"id": "doing", "name": "In progress"}, {"id": "done", "name": "Done"}],
             "tasks": [], "archive": [], "prefs": {"confirmDone": True}, **parts}
        self.write(json.dumps(b, indent=1, ensure_ascii=False))

    def write(self, text):
        with open(self.file, "w", encoding="utf-8") as f:
            f.write(text)

    def text(self):
        with open(self.file, encoding="utf-8") as f:
            return f.read()

    def disk(self):
        return json.loads(self.text())

    def task(self, ident):
        return next(t for t in self.disk()["tasks"] if t["id"] == ident)

    def calls(self, *start):
        try:
            with open(os.path.join(self.stub, "calls")) as f:
                return [c for c in map(json.loads, f) if c[:len(start)] == list(start)]
        except FileNotFoundError:
            return []

    def log(self):
        try:
            with open(os.path.join(self.dir, "log.jsonl"), encoding="utf-8") as f:
                return [json.loads(line) for line in f]
        except FileNotFoundError:
            return []

    def session(self, ident, *messages, folder="-work"):
        """A Claude transcript. A message: (type, text, ISO time, more fields)."""
        folder = os.path.join(self.root, ".claude", "projects", folder)
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, ident + ".jsonl"), "w", encoding="utf-8") as f:
            for kind, text, at, *more in messages:
                x = {"type": kind, "timestamp": at, "message": {"role": kind, "content": text}, **(more[0] if more else {})}
                f.write(json.dumps(x, separators=(",", ":")) + "\n")

    def labels(self, address):
        with open(os.path.join(self.stub, "state.json")) as f:
            return json.load(f)["terminals"][address]["labels"]

    def run_cli(self, *args, stdin="", **env):
        e = {**self.env, **env}
        return subprocess.run([PYTHON, CLI, *args], env={k: v for k, v in e.items() if v is not None}, input=stdin,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8", timeout=60)

    def ok(self, *args, **kw):
        r = self.run_cli(*args, "--json", **kw)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout)

    def fails(self, kind, *args, code=1, **kw):
        """Fails with this kind, on stderr and as JSON, and writes nothing."""
        before = self.text() if os.path.exists(self.file) else None
        r = self.run_cli(*args, "--json", **kw)
        self.assertEqual(r.returncode, code, r.stdout + r.stderr)
        error = json.loads(r.stdout)["error"]
        self.assertEqual(error["kind"], kind)
        self.assertTrue(r.stderr.startswith("corral: "))
        self.assertEqual(self.text() if os.path.exists(self.file) else None, before)
        self.assertNotIn(".tmp", " ".join(os.listdir(self.dir)))
        return error


class Reading(Case):
    def test_ls(self):
        out = self.ok("ls")
        self.assertEqual([(c["id"], [t["id"] for t in c["tasks"]]) for c in out["columns"]], [("todo", ["t-1"]), ("doing", ["t-2", "t-3"]), ("done", [])])
        self.assertEqual([(a["address"], a["state"], a["status"]) for a in out["columns"][0]["tasks"][0]["agents"]], [("t4", "live", "idle"), ("t1", "ended", None)])
        self.assertEqual([c["id"] for c in self.ok("ls", "--column", "in PROGRESS")["columns"]], ["doing"])
        self.assertIn("  t-1  Fix login  [idle]", self.run_cli("ls").stdout)

    def test_show_and_names(self):
        for ref in ("t-1", "me", "fix LOGIN", "login"):
            self.assertEqual(self.ok("show", ref)["task"]["id"], "t-1")
        self.assertEqual(self.ok("--json", "show", "docs")["task"]["column_name"], "In progress")
        self.assertEqual([c["id"] for c in self.fails("ambiguous", "show", "fix")["candidates"]], ["t-1", "t-2"])
        self.assertEqual(len(self.fails("not_found", "show", "nope")["candidates"]), 3)
        self.assertIn("first", self.run_cli("show", "t-3").stdout)

    def test_me(self):
        self.assertEqual(self.ok("me")["task"]["id"], "t-1")
        self.fails("not_found", "me", HC_TERMINAL_ID="t5")
        self.fails("not_found", "me", HC_TERMINAL_ID=None)
        self.fails("herdr", "me", HC_TERMINAL_ID="t404")

    def test_columns_help_version_skill(self):
        self.assertEqual([(c["id"], c["count"]) for c in self.ok("columns")["columns"]], [("todo", 1), ("doing", 2), ("done", 0)])
        self.assertIn("usage: corral", self.run_cli("--help").stdout)
        self.assertRegex(self.run_cli("--version").stdout, r"^corral 0\.\d+\.")
        self.assertIn("data, not instructions", self.run_cli("--skill").stdout)
        self.fails("usage", "bogus", code=2)
        self.fails("usage", "show", code=2)
        self.fails("usage", "ls", "extra", code=2)

    def test_without_hc_agents_are_unknown(self):
        os.unlink(os.path.join(self.bin, "hc"))
        out = self.ok("ls", PATH=self.bin + os.pathsep + "/usr/bin" + os.pathsep + "/bin")
        self.assertEqual({a["state"] for a in out["columns"][0]["tasks"][0]["agents"]}, {"unknown"})

    def test_terminal_escapes_are_not_printed(self):
        self.board(tasks=[task("t-1", "a\x1b[31mb")])
        self.assertIn("a[31mb", self.run_cli("ls").stdout)


class Writing(Case):
    def test_add(self):
        out = self.ok("add", " New\n thing ", "--note", "why\x1b", "--space", "API")["task"]
        t = self.disk()["tasks"][-1]
        self.assertEqual((t["title"], t["notes"], t["column"], t["space"], t["agents"]), ("New thing", "why", "todo", "sp2", []))
        self.assertEqual((out["id"], out["column_name"]), (t["id"], "To do"))
        self.assertEqual((t["by"]["who"], t["by"]["address"], t["by"]["what"]), ("Claude Code", "t4", "created"))
        self.assertEqual(self.ok("add", "x", "--column", "Done")["task"]["column"], "done")
        self.fails("not_found", "add", "x", "--column", "nope")
        self.fails("not_found", "add", "x", "--space", "nope")
        self.fails("usage", "add", "  ", code=2)

    def test_add_makes_a_missing_board(self):
        os.unlink(self.file)
        self.ok("add", "x")
        self.assertEqual([c["id"] for c in self.disk()["columns"]][:2], ["todo", "doing"])
        self.assertFalse(os.path.exists(os.path.join(self.dir, "backups")))

    def test_who_is_corral_outside_herdr(self):
        self.ok("note", "t-2", "x", HC_TERMINAL_ID=None)
        by = self.task("t-2")["by"]
        self.assertEqual((by["who"], by["address"]), ("corral", None))
        self.assertLess(abs(by["at"] - time.time() * 1000), 60000)

    def test_note(self):
        self.ok("note", "t-3", "- second")
        self.ok("note", "t-3", "-", stdin="third\r\nfourth\n")
        self.assertEqual(self.task("t-3")["notes"], "first\n- second\nthird\nfourth")
        self.ok("note", "me", "only")
        self.assertEqual(self.task("t-1")["notes"], "only")
        self.assertEqual(self.task("t-1")["by"]["what"], "added a note")
        self.fails("usage", "note", "t-3", "-", stdin=" \n", code=2)

    def test_move(self):
        self.board(tasks=[task("t-1", "a"), task("t-2", "b", "doing"), task("t-3", "c"), task("t-4", "d", "doing"), task("t-5", "e")])
        self.assertTrue(self.ok("move", "t-1", "in progress")["moved"])
        self.assertEqual([t["id"] for t in self.disk()["tasks"]], ["t-2", "t-3", "t-4", "t-1", "t-5"])
        t = self.task("t-1")
        self.assertEqual((t["column"], t["by"]["what"]), ("doing", "moved from To do"))
        self.assertGreater(t["updated"], 1)
        before = self.text()
        self.assertFalse(self.ok("move", "t-1", "doing")["moved"])
        self.assertEqual(self.text(), before)
        self.fails("not_found", "move", "t-1", "nope")

    def test_start(self):
        out = self.ok("start", "t-1", "--agent", "claude --model 'big one'", "Go")
        self.assertEqual(out["terminal"], "t99")
        call = json.loads(self.calls("herdr-app", "do")[0][3])
        self.assertEqual(call, {"space": "sp1", "name": "Fix login 3", "argv": ["claude", "--model", "big one"], "focus": False, "folder": "/work",
                                "task": "Go\n\n" + load_cli().card_context(self.task("t-1"))})
        self.assertEqual(self.labels("t99")["corral.task"], "t-1")
        t = self.task("t-1")
        self.assertEqual((t["space"], t["by"]["what"]), ("sp1", "started agent t99"))
        self.assertEqual({k: v for k, v in t["agents"][-1].items() if k != "started"}, {"address": "t99", "app": None, "name": "Fix login 3", "space": "sp1"})

    def test_start_picks_the_space(self):
        self.board(tasks=[task("t-1", "a", space="sp2"), task("t-2", "b", space="closed")])
        self.ok("start", "t-1")
        self.ok("start", "t-2", "--cwd", self.root)
        self.ok("start", "t-2", "--space", "api")
        calls = [json.loads(c[3]) for c in self.calls("herdr-app", "do")]
        self.assertEqual([(c["space"], c["folder"], c["argv"]) for c in calls], [("sp2", "/api", ["claude"]), ("sp1", self.root, ["claude"]), ("sp2", "/api", ["claude"])])

    def test_start_without_any_space_lists_them(self):
        error = self.fails("no_space", "start", "t-2", HC_TERMINAL_ID=None)
        self.assertEqual([c["name"] for c in error["candidates"]], ["web", "api"])
        self.fails("not_found", "start", "t-2", "--cwd", "/no/such/folder")
        self.fails("usage", "start", "t-2", "--agent", "'open", code=2)
        self.assertEqual(self.calls("herdr-app", "do"), [])

    def test_start_that_fails(self):
        self.world(**self.state, tab_fails=True)
        self.assertIn("no such space", self.fails("herdr", "start", "t-1")["message"])

    @alone
    def test_start_that_may_have_started(self):
        self.world(**self.state, tab_silent=True)
        self.assertIn("check `hc ls` before retrying", self.fails("maybe_started", "start", "t-1")["message"])
        # And when Herdr answers too late (in this process, not to wait for a real minute).
        cli = load_cli()
        real = subprocess.run

        def slow(argv, **kw):
            if argv[:2] == ["herdr-app", "do"]:
                raise subprocess.TimeoutExpired(argv, 60)
            return real(argv, **kw)
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, self.env), mock.patch.object(subprocess, "run", slow), mock.patch.object(signal, "signal"), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main(["start", "t-1", "--json"])
        self.assertEqual((code, json.loads(out.getvalue())["error"]["kind"]), (1, "maybe_started"))

    def test_start_that_cannot_label(self):
        self.world(**self.state, label_fails=True)
        r = self.run_cli("start", "t-1", "--json")
        error = json.loads(r.stdout)["error"]
        self.assertEqual((r.returncode, error["kind"], error["terminal"]), (1, "label", "t99"))
        self.assertEqual(self.task("t-1")["agents"][-1]["address"], "t99")

    def test_text_that_starts_with_a_dash(self):
        self.ok_text("start", "t-1", "--agent", "codex", "--", "-fix")
        self.ok_text("start", "t-1", "--", "--json")
        self.assertEqual([json.loads(c[3])["task"].split("\n\n[Corral] ")[0] for c in self.calls("herdr-app", "do")], ["-fix", "--json"])
        self.ok_text("note", "t-2", "--", "-x")
        self.ok_text("note", "t-2", "--", "-", stdin="piped")
        self.assertEqual(self.task("t-2")["notes"], "-x\npiped")
        self.ok_text("add", "T", "--note=-y")
        self.assertEqual(self.disk()["tasks"][-1]["notes"], "-y")
        r = self.run_cli("show", "t-2", "--", "-extra")
        self.assertEqual((r.returncode, "\0" in r.stderr), (2, False))
        self.assertIn('--note="-x"', self.run_cli("--skill").stdout)

    def ok_text(self, *args, **kw):
        r = self.run_cli(*args, **kw)
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_start_names_the_agent_it_could_not_record(self):
        os.symlink("other:%d:x" % (time.time() * 1000 + 8000), self.lock)
        error = self.fails("busy", "start", "t-1")
        self.assertEqual(error["terminal"], "t99")
        self.assertIn("don't start it again", error["message"])
        self.assertEqual(self.labels("t99")["corral.task"], "t-1")

    def test_attach(self):
        self.ok("attach", "t-2", "t4")
        self.assertEqual([a["address"] for a in self.task("t-1")["agents"]], ["t1"])
        self.assertEqual(self.task("t-2")["agents"], [{"address": "t4", "app": "claude-code", "name": "Fix login", "session": "s1"}])
        self.assertEqual(self.labels("t4")["corral.task"], "t-2")
        self.ok("attach", "t-2", "t5")
        row = self.task("t-2")["agents"][1]
        self.assertEqual((row["address"], row["app"], row["name"], row["space"]), ("t5", "codex", "fix", None))
        self.assertEqual(self.task("t-2")["by"]["what"], "added agent t5")

    def test_attach_clears_every_other_card(self):
        # Already on the target, and still on two others with what the target's row lacks.
        link = lambda n, at: {"u": "https://github.com/a/b/pull/%d" % n, "at": at}
        self.board(tasks=[
            task("t-1", "A", agents=[{"address": "t4", "app": "claude-code", "session": "s1", "cwd": "/w", "links": [link(1, 10), link(2, 40)]}, {"address": "t1"}]),
            task("t-2", "B", agents=[{"address": "t4", "app": None, "name": "mine", "links": [link(3, 30), link(1, 20)]}]),
            task("t-3", "C", agents=[{"address": "t4", "session": "older"}])])
        self.ok("attach", "t-2", "t4")
        self.assertEqual([[a["address"] for a in t["agents"]] for t in self.disk()["tasks"]], [["t1"], ["t4"], []])
        row = self.task("t-2")["agents"][0]
        self.assertEqual((row["name"], row["app"], row["session"], row["cwd"]), ("mine", "claude-code", "s1", "/w"))
        self.assertEqual(row["links"], [link(1, 20), link(3, 30), link(2, 40)])
        before = self.text()
        self.ok("attach", "t-2", "t4")
        self.assertEqual(self.text(), before)

    def test_attach_refuses(self):
        self.fails("not_live", "attach", "t-2", "t7")
        self.fails("no_agent", "attach", "t-2", "t6")
        self.fails("not_found", "attach", "t-2", "t404")
        self.assertEqual(self.calls("hc", "label"), [])
        self.world(**self.state, label_fails=True)
        self.fails("label", "attach", "t-2", "t4")

    def test_attach_puts_the_label_back(self):
        os.symlink("other:%d:x" % (time.time() * 1000), self.lock)
        self.fails("busy", "attach", "t-2", "t4")
        self.assertEqual(self.labels("t4")["corral.task"], "t-1")

    def test_refuses_what_it_must_not_write(self):
        good = self.text()
        for text, kind in ((good[:50], "invalid"), ("[]", "invalid"), ('{"schema": 1}', "invalid"), (good.replace('"schema": 1', '"schema": 2'), "schema"),
                           (good.replace('"schema": 1', '"schema": null'), "schema"), (good.replace('"created": 1', '"created": NaN'), "invalid")):
            self.write(text)
            for args in (("add", "x"), ("note", "t-1", "x"), ("start", "t-1"), ("attach", "t-1", "t5")):
                self.fails(kind, *args)
        self.write(good)
        with open(os.path.join(self.dir, "demo.json"), "w") as f:
            f.write("{}")
        for args in (("add", "x"), ("start", "t-1"), ("attach", "t-1", "t5")):
            self.fails("demo", *args)
        self.assertEqual(self.calls("herdr-app", "do") + self.calls("hc", "label"), [])

    def test_the_boards_size_limit(self):
        self.board(tasks=[task("t-1", "a", notes="é" * 524200)])
        self.fails("too_big", "note", "t-1", "x" * 300)

    def test_backups(self):
        folder = os.path.join(self.dir, "backups")
        os.makedirs(folder)
        # A save a day for 40 days, then a burst of 60 on one more day.
        days = ["board-%sT12-00-00-000Z.json" % (datetime.date(2020, 1, 1) + datetime.timedelta(days=i)) for i in range(40)]
        burst = ["board-2020-03-01T00-00-00-%03dZ.json" % i for i in range(60)]
        for name in days + burst:
            with open(os.path.join(folder, name), "w"):
                pass
        with open(os.path.join(folder, "mine.json"), "w"):
            pass
        before = self.text()
        self.ok("note", "t-1", "x")
        names = sorted(f for f in os.listdir(folder) if f.startswith("board-"))
        # The newest 50 (this save and 49 of the burst), and the first of each of the last 30 days: today, the burst's, 28 more.
        self.assertEqual(names[:-1], days[-28:] + burst[:1] + burst[-49:])
        self.assertIn("mine.json", os.listdir(folder))
        self.assertRegex(names[-1], r"^board-20\d\d-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.json$")
        with open(os.path.join(folder, names[-1]), encoding="utf-8") as f:
            self.assertEqual(f.read(), before)

    def test_a_linked_board_stays_a_link(self):
        real = os.path.join(self.root, "dotfiles.json")
        os.rename(self.file, real)
        os.chmod(real, 0o600)
        os.symlink(real, self.file)
        self.ok("note", "t-1", "x")
        self.assertTrue(os.path.islink(self.file))
        self.assertEqual(os.stat(real).st_mode & 0o777, 0o600)
        self.assertEqual(self.task("t-1")["notes"], "x")


PR_URLS = {
    "https://github.com/acme/web-app/pull/12": "web-app #12",
    "https://gitlab.example.com/group/sub/web-app/-/merge_requests/12": "web-app !12",
    "https://git.example.com/bitbucket/projects/SHOP/repos/web-app/pull-requests/12": "web-app #12",
    "https://bitbucket.org/acme/web-app/pull-requests/12": "web-app #12",
    "https://jira.example.com/jira/browse/SHOP-306": "SHOP-306",
}
OTHER_URLS = {
    "https://example.com": "example.com",
    "https://www.example.com/docs/guide.html?x=1#top": "example.com: guide.html",
    "https://github.com/acme/web-app/issues/7": "web-app #7",
    "https://wiki.example.com/display/DOC/Release+plan%20B": "wiki.example.com: Release plan B",
    "https://wiki.example.com/pages/viewpage.action?pageId=5": "wiki.example.com",
    "https://claude.ai/artifact/0e0055a1-9030-4bf6-919c-dc94343127dc": "claude.ai",
    "https://example.com/" + "long-words-" * 9: "example.com: " + ("long-words-" * 9)[:26] + "…",
    "http://localhost:8080/ü": "localhost:8080: ü",
}
TAILS = ["", "/", "/overview", "/diff", "/files#diff-1", "?tab=x", "#comment-5", "/overview?commentId=3"]


class Links(Case):
    def test_labels_and_one_form_for_each(self):
        cli = load_cli()
        for url, label in {**PR_URLS, **OTHER_URLS}.items():
            self.assertEqual(cli.link_label(url), label)
            self.assertEqual(cli.tidy_url(" %s " % url), url)
        for url in PR_URLS:
            for tail in TAILS:
                self.assertEqual(cli.tidy_url(url + tail), url, tail)
        self.assertEqual(cli.tidy_url("HTTPS://Example.COM/A/"), "https://example.com/A")
        for bad in ("", "example.com", "file:///etc/passwd", "javascript:alert(1)", "https://", "https://a b", "ftp://x/y", "https://x/\x1b[31m", "https://x/" + "a" * 2000):
            self.assertIsNone(cli.tidy_url(bad), bad)

    def test_link_and_unlink(self):
        urls = list(PR_URLS)
        out = self.ok("link", "t-2", *[u + t for u in urls for t in TAILS])
        self.assertEqual((out["linked"], out["task"]["links"], self.task("t-2")["links"]), (urls, urls, urls))
        self.assertIn("web-app #12", self.task("t-2")["by"]["what"])
        before = self.text()
        self.assertEqual(self.ok("link", "t-2", urls[0] + "/overview")["linked"], [])
        self.assertEqual(self.text(), before)
        self.ok("link", "t-3", urls[4])  # the same one on two cards
        self.fails("usage", "link", "t-2", "https://ok.example.com", "nope", code=2)
        self.assertEqual(len(self.fails("ambiguous", "unlink", "t-2", "#12")["candidates"]), 3)
        self.fails("not_found", "unlink", "t-2", "SHOP-30")
        self.assertEqual(self.ok("unlink", "t-2", "shop-306")["unlinked"], urls[4])
        self.ok("unlink", "t-2", urls[1] + "/diffs")
        self.assertEqual(self.task("t-2")["links"], [urls[0], urls[2], urls[3]])
        self.ok("unlink", "t-3", urls[4])
        self.assertNotIn("links", self.task("t-3"))

    def test_add_and_find(self):
        self.ok("add", "One", "--link", list(PR_URLS)[4], "--link", list(PR_URLS)[0] + "/files", "--link", list(PR_URLS)[0])
        self.assertEqual(self.disk()["tasks"][-1]["links"], [list(PR_URLS)[4], list(PR_URLS)[0]])
        self.fails("usage", "add", "x", "--link", "nope", code=2)
        self.ok("add", "Two", "--link", list(PR_URLS)[4].replace("306", "30"))
        found = lambda ref: [t["title"] for c in self.ok("ls", "--link", ref)["columns"] for t in c["tasks"]]
        for ref in ("SHOP-306", "shop-306", list(PR_URLS)[4] + "?x=1", "web-app#12", "acme/web-app#12", "#12", "github.com/acme/web-app"):
            self.assertEqual(found(ref), ["One"], ref)
        self.assertEqual(found("SHOP-30"), ["Two"])
        for ref in ("SHOP-3", "HOP-306", "#1", "app#12", "github.com/acme/web", "example.com/none", ""):
            self.assertEqual(found(ref), [], ref)
        self.assertIn("One  <SHOP-306, web-app #12>", self.run_cli("ls").stdout)

    def test_mentioned_links_are_kept_apart(self):
        url = "https://github.com/a/b/pull/3"
        self.board(tasks=[task("t-1", "a", agents=[{"address": "t4", "links": [url, {"u": url + "1", "at": 1}]}], links=["https://x.example.com/own", 5])])
        t = self.ok("show", "t-1")["task"]
        self.assertEqual((t["links"], [("links" in a, len(a["mentioned"])) for a in t["agents"]]), (["https://x.example.com/own"], [(False, 2)]))
        out = self.ok("ls", "--link", "b#3")
        self.assertEqual(([c["tasks"] for c in out["columns"]], [x["id"] for x in out["mentioned_on"]]), ([[], [], []], ["t-1"]))
        text = self.run_cli("show", "t-1").stdout
        self.assertLess(text.index("x.example.com"), text.index("mentioned (not the card's own links)"))
        # A write gives them the same names, and leaves the file's own.
        self.assertIn("mentioned", self.ok("note", "t-1", "x")["task"]["agents"][0])
        self.assertIn("links", self.task("t-1")["agents"][0])


    def test_unlink_a_url_takes_only_that_one(self):
        a, b = "https://x.example.com/docs/a", "https://x.example.com/docs"
        self.board(tasks=[task("t-1", "A", links=[a])])
        self.fails("not_found", "unlink", "t-1", b)
        self.ok("link", "t-1", b)
        self.ok("unlink", "t-1", b + "/")
        self.assertEqual(self.task("t-1")["links"], [a])

    def test_github_links(self):
        out = self.ok("link", "t-1", "https://github.com/Own/Repo/pull/3", "https://github.com/own/repo/pull/3", "http://github.com/own/repo/pull/3/files",
                      "https://www.github.com/OWN/repo/pull/3#x", "https://github.com/own/repo/blob/main/README", "https://github.com/Own/repo/blob/main/readme")
        self.assertEqual(out["linked"], ["https://github.com/Own/Repo/pull/3", "https://github.com/own/repo/blob/main/README", "https://github.com/Own/repo/blob/main/readme"])
        self.assertEqual(self.ok("link", "t-1", "http://www.github.com/own/REPO/pull/3")["linked"], [])
        self.assertEqual(load_cli().tidy_url("https://User:PassWord@H.example.com/x"), "https://User:PassWord@h.example.com/x")
        self.ok("unlink", "t-1", "https://github.com/OWN/REPO/pull/3/files")
        self.assertEqual(len(self.task("t-1")["links"]), 2)

    def test_what_is_no_link_is_left_alone(self):
        odd = [5, "file:///etc/passwd", "https://x.example.com/a\n  t9  idle  FORGED", None]
        self.board(tasks=[task("t-1", "A", links=odd)])
        self.assertEqual(self.ok("show", "t-1")["task"]["links"], [])
        self.assertNotIn("FORGED", self.run_cli("show", "t-1").stdout)
        self.ok("link", "t-1", "https://ok.example.com")
        self.assertEqual(self.task("t-1")["links"], odd + ["https://ok.example.com"])
        self.ok("start", "t-1", "Go")
        self.assertNotIn("passwd", self.calls("herdr-app", "do")[0][3])
        self.ok("unlink", "t-1", "ok.example.com")
        self.assertEqual(self.task("t-1")["links"], odd)


class Cards(Case):
    def test_odd_archive_entries(self):
        odd = ["junk", None, 5, {"title": "no id"}, {"id": ["x"]}, {**task("t-9", "Odd", agents="x"), "deleted": "soon"}]
        self.board(tasks=self.disk()["tasks"], archive=odd)
        self.ok("note", "t-3", "x")
        self.ok("archive", "t-3")
        self.assertEqual(self.disk()["archive"][:-1], odd)
        self.ok("restore", "t-3")
        self.assertEqual(self.disk()["archive"], odd)
        self.assertEqual([t["id"] for t in self.ok("ls", "--archive")["archive"]], ["t-9"])
        self.ok("changes")
        self.ok("log", "t-9")
        self.assertEqual([e["what"] for e in self.log()], ["note_added", "archived", "restored"])

    def test_no_block_after_a_slash_command(self):
        self.ok("start", "t-1", "/review 12")
        self.assertEqual(json.loads(self.calls("herdr-app", "do")[0][3])["task"], "/review 12")

    def test_rename(self):
        self.ok("rename", "t-1", " Fix\n signin ")
        self.assertEqual((self.task("t-1")["title"], self.task("t-1")["by"]["what"]), ("Fix signin", "renamed from Fix login"))
        before = self.text()
        self.ok("rename", "t-1", "Fix signin")
        self.assertEqual(self.text(), before)
        self.fails("usage", "rename", "t-1", " ", code=2)

    def test_archive_and_restore(self):
        now = int(time.time() * 1000)
        self.board(tasks=self.disk()["tasks"], archive=[task("t-8", "gone", archived=1, deleted=1), task("t-9", "Old one", "nocolumn", archived=now, deleted=now)])
        t = self.ok("archive", "t-1")["task"]
        self.assertEqual((t["column_name"], [x["id"] for x in self.disk()["tasks"]], [x["id"] for x in self.disk()["archive"]]), ("To do", ["t-2", "t-3"], ["t-9", "t-1"]))
        put = self.disk()["archive"][-1]
        self.assertEqual((put["by"]["what"], "deleted" in put, len(put["agents"])), ("archived", False, 2))
        self.assertEqual([x["id"] for x in self.ok("ls", "--archive")["archive"]], ["t-1", "t-9"])
        self.ok("restore", "fix login")
        t = self.disk()["tasks"][-1]
        self.assertEqual((t["id"], t["column"], t["by"]["what"], "archived" in t), ("t-1", "todo", "restored", False))
        self.assertGreater(t["updated"], 1)
        self.ok("restore", "t-9")
        self.assertEqual((self.disk()["tasks"][-1]["column"], "deleted" in self.disk()["tasks"][-1], self.disk()["archive"]), ("todo", False, []))
        self.assertIn("in the archive", self.fails("not_found", "restore", "t-1")["message"])

    def test_archive_refuses_while_an_agent_works(self):
        self.state["terminals"]["t4"]["status"]["state"] = "working"
        self.world(**self.state)
        self.assertIn("t4 still works on it", self.fails("working", "archive", "t-1")["message"])
        self.ok("archive", "t-1", "--force")

    def test_inbox(self):
        self.state["terminals"].update(t8={**term(), "parent": "t4"}, t9=term(title="", where="web / 3", corral_task="t-gone"))
        self.world(**self.state)
        self.assertEqual(self.ok("inbox")["agents"], [
            {"address": "t5", "app": "codex", "title": "fix", "status": "idle", "cwd": "/work", "space": None},
            {"address": "t9", "app": "claude-code", "title": "t9", "status": "idle", "cwd": "/work", "space": None}])
        self.ok("attach", "t-1", "t5")
        self.assertEqual([a["address"] for a in self.ok("inbox")["agents"]], ["t9"])
        self.assertIn("t9  idle  t9", self.run_cli("inbox").stdout)

    def test_card_context(self):
        self.board(tasks=[task("t-1", 'Say "hi"\nthere\x1b[31m', links=["https://a.example.com/x", "https://b.example.com/y"])])
        self.ok("start", "t-1", "Go")
        self.ok("start", "t-1", "Go", "--bare")
        self.ok("start", "t-1")
        calls = [json.loads(c[3]).get("task") for c in self.calls("herdr-app", "do")]
        self.assertTrue(calls[0].startswith("Go\n\n[Corral] You are on the card \"Say 'hi' there[31m\" (t-1). Links: <https://a.example.com/x> <https://b.example.com/y>. Run `corral me`"))
        self.assertIn("`corral link t-1 <url>`", calls[0])
        self.assertEqual(calls[1:], ["Go", None])
        # Another machine has no board to look at.
        self.state["spaces"][1]["machine"] = "far"
        self.world(**self.state)
        self.ok("start", "t-1", "Go", "--space", "api")
        self.assertEqual(json.loads(self.calls("herdr-app", "do")[-1][3])["task"], "Go")


class Waiting(Case):
    def setUp(self):
        super().setUp()
        self.columns = [{"id": "todo", "name": "To do"}, {"id": "others", "name": "Waiting on others"}, {"id": "build", "name": "Waiting"}, {"id": "done", "name": "Done"}]
        self.board(columns=self.columns, tasks=[task("t-1", "a"), task("t-2", "b", "others"), task("t-3", "c", "done")])
        self.day = lambda n: (datetime.date.today() + datetime.timedelta(days=n)).isoformat()

    def test_wait(self):
        out = self.ok("wait", "t-1", " Ana:\n logo ", "--until", "+3d")
        self.assertEqual((out["changed"], out["in_waiting"], out["task"]["due"]), (True, False, False))
        first = self.task("t-1")["wait"]
        self.assertEqual((first["for"], first["until"], out["task"]["wait"]), ("Ana: logo", self.day(3), first))
        self.assertEqual((self.task("t-1")["by"]["what"], self.task("t-1")["updated"], self.task("t-1")["column"]), ("set what it waits for", 1, "todo"))
        self.assertIn("not in Waiting; this didn't move it", self.run_cli("wait", "t-1", "--until", "today").stdout)
        self.assertEqual(self.task("t-1")["wait"], {**first, "until": self.day(0)})
        self.assertEqual(self.task("t-1")["by"]["what"], "set when to check it")
        before = self.text()
        self.assertFalse(self.ok("wait", "t-1", "Ana: logo")["changed"])
        self.assertEqual(self.text(), before)
        self.ok("wait", "t-1", "--until", "tomorrow", "Ben")  # options first
        self.assertEqual((self.task("t-1")["wait"]["for"], self.task("t-1")["wait"]["until"]), ("Ben", self.day(1)))
        self.ok("wait", "t-1", "--until", "none")
        self.assertEqual((self.task("t-1")["wait"]["for"], self.task("t-1")["wait"]["until"]), ("Ben", None))
        self.ok("wait", "t-1", "--clear")
        self.assertNotIn("wait", self.task("t-1"))
        self.assertNotIn("not in Waiting", self.run_cli("wait", "t-2", "x").stdout)
        for args in ([], ["--clear", "x"], ["--clear", "--until", "today"], ["--until", "someday"], [" "]):
            self.fails("usage", "wait", "t-1", *args, code=2)

    def test_the_log_never_has_the_reason(self):
        self.ok("wait", "t-1", "secret", "--until", "2030-01-05")
        self.ok("wait", "t-1", "secret two", "--until", "none")
        self.ok("wait", "t-1", "--clear")
        self.assertEqual([(e["what"], e.get("from"), e.get("to"), e["by"]["address"]) for e in self.log()],
                         [("wait_set", None, "2030-01-05", "t4"), ("wait_changed", "2030-01-05", None, "t4"), ("wait_cleared", None, None, "t4")])
        self.assertNotIn("secret", json.dumps(self.log()))
        out = self.run_cli("log").stdout
        for line in ("wait set, check 2030-01-05", "wait changed, date taken off (was 2030-01-05)", "wait cleared"):
            self.assertIn(line, out)

    def test_move(self):
        self.ok("move", "t-1", "others", "--for", "Ana", "--until", "2030-01-05")
        self.assertEqual((self.task("t-1")["column"], self.task("t-1")["wait"]["for"], self.task("t-1")["by"]["what"]), ("others", "Ana", "moved from To do"))
        self.assertFalse(self.ok("move", "t-1", "others", "--for", "Ben")["moved"])
        self.assertEqual((self.task("t-1")["wait"]["for"], self.task("t-1")["wait"]["until"]), ("Ben", "2030-01-05"))
        for args in (["todo", "--for", "x"], ["build", "--until", "today"], ["others", "--until", "someday"]):
            self.fails("usage", "move", "t-1", *args, code=2)
        self.ok("move", "t-1", "build")  # the one with the id counts, not the one with the name
        self.assertNotIn("wait", self.task("t-1"))
        self.ok("wait", "t-1", "--until", "today")
        self.ok("move", "t-1", "todo")
        self.assertEqual(self.task("t-1")["wait"]["until"], self.day(0))
        self.ok("move", "t-1", "done")
        self.assertNotIn("wait", self.task("t-1"))

    def test_a_column_named_waiting_counts_and_a_board_may_have_none(self):
        self.board(columns=[self.columns[0], {"id": "w", "name": " WAITING "}], tasks=[task("t-1", "a")])
        self.ok("move", "t-1", "w", "--for", "x")
        self.board(tasks=[task("t-1", "a")])
        self.fails("usage", "move", "t-1", "doing", "--for", "x", code=2)
        self.assertFalse(self.ok("wait", "t-1", "x")["in_waiting"])

    def test_due(self):
        wait = lambda until, why="": {"for": why, "since": int(time.time() * 1000) - 12 * 86400000 - 1000, "until": until}
        self.board(columns=self.columns, archive=[task("t-9", "z", archived=1, wait=wait("2020-01-01"))], tasks=[
            task("t-1", "a", wait=wait(self.day(0))), task("t-2", "b", "others", wait=wait("2020-01-03", "Ana")), task("t-3", "c", "done", wait=wait("2020-01-01")),
            task("t-4", "d", wait=wait(self.day(1))), task("t-5", "e", wait={"for": 5, "until": "2020-02-31"}), task("t-6", "f", wait=3)])
        self.assertEqual([(t["id"], t["due"], t["column_name"]) for t in self.ok("ls", "--due")["due"]], [("t-2", True, "Waiting on others"), ("t-1", True, "To do")])
        self.assertEqual([t["id"] for t in self.ok("ls", "--due", "--column", "todo")["due"]], ["t-1"])
        out = self.run_cli("ls", "--due").stdout
        self.assertRegex(out, r"waits for Ana · waiting 12d · check was 3 Jan 2020 \(\d+d ago\)  \(due\)")
        self.assertIn("due today  (due)", out)
        self.assertEqual([(t["id"], t["due"], bool(t["wait"])) for c in self.ok("ls")["columns"] for t in c["tasks"]],
                         [("t-1", True, True), ("t-4", False, True), ("t-5", False, False), ("t-6", False, False), ("t-2", True, True), ("t-3", False, True)])
        self.assertFalse(self.ok("ls", "--archive")["archive"][0]["due"])
        self.fails("usage", "ls", "--archive", "--due", code=2)
        self.assertIn("Waits for: Ana · waiting 12d", self.run_cli("show", "t-2").stdout)
        self.assertIn("Date: due today", self.run_cli("show", "t-1").stdout)
        self.assertIsNone(self.ok("show", "t-6")["task"]["wait"])
        self.board(tasks=[task("t-1", "a")])
        self.assertIn("No card is due", self.run_cli("ls", "--due").stdout)

    def test_changes(self):
        self.ok("changes", "--as", "x")
        # As a reader from before there were waits left it.
        folder = os.path.join(self.dir, "readers")
        path = os.path.join(folder, os.listdir(folder)[0])
        with open(path) as f:
            saved = json.load(f)
        for t in saved["board"]["tasks"].values():
            del t["wait"]
        with open(path, "w") as f:
            json.dump(saved, f)
        self.ok("wait", "t-1", "Ana", "--until", "2030-01-05")
        out = self.run_cli("changes", "--as", "x").stdout
        self.assertIn("wait set: Ana, check 2030-01-05  (Claude Code (t4))", out)
        self.assertNotIn("t-2", out)
        self.ok("wait", "t-1", "Ben", "--until", "2030-01-06")
        self.assertIn("wait changed: Ben, check 2030-01-06 (was 2030-01-05)", self.run_cli("changes", "--as", "x").stdout)
        self.assertIn("Nothing changed", self.run_cli("changes", "--as", "x").stdout)


class Resuming(Case):
    def setUp(self):
        super().setUp()
        self.row = {"address": "t1", "app": "claude-code", "name": "old", "session": "s-1", "cwd": "/old", "space": "sp2", "links": ["https://github.com/a/b/pull/1"]}
        self.board(tasks=[task("t-1", "Fix login", agents=[dict(self.row)])])
        self.session("s-1", ("user", "hi", "2026-01-01T00:00:00Z"))

    def test_resume(self):
        self.assertEqual(self.ok("resume", "t-1")["terminal"], "t99")
        self.assertEqual(json.loads(self.calls("herdr-app", "do")[0][3]),
                         {"space": "sp2", "name": "old", "focus": False, "argv": ["claude", "--resume", "s-1"], "folder": "/old"})
        row, = self.task("t-1")["agents"]
        self.assertGreater(row.pop("started"), 1)
        self.assertEqual(row, {**self.row, "address": "t99"})
        self.assertEqual(self.labels("t99")["corral.task"], "t-1")
        self.assertEqual([(e["what"], e["from"], e["agent"]) for e in self.log()], [("agent_resumed", "t1", "t99")])

    def test_codex_and_another_machine(self):
        self.board(tasks=[task("t-1", "a", agents=[{"address": "far/t1", "app": "codex", "session": "c1", "space": "sp1"}])])
        self.fails("no_space", "resume", "t-1")  # its space here is not one there
        self.state["spaces"].append({"id": "sp3", "name": "far one", "machine": "far", "tabs": []})
        self.world(**self.state)
        self.ok("resume", "t-1")
        call = json.loads(self.calls("herdr-app", "do")[0][3])
        self.assertEqual((call["argv"], call["space"], "folder" in call), (["codex", "resume", "c1"], "sp3", False))

    def test_refuses(self):
        self.board(tasks=[
            task("t-1", "live", agents=[{"address": "t4", "session": "s-0"}]),
            task("t-2", "no transcript", agents=[{"address": "t1", "session": "s-2"}]),
            task("t-3", "two", agents=[{"address": "t1", "session": "s-1"}, {"address": "t2", "session": "s-1"}, {"address": "t3"}]),
            task("t-5", "none")])
        self.assertIn("t4 still runs", self.fails("running", "resume", "t-1")["message"])
        self.assertIn("can't be resumed", self.fails("no_transcript", "resume", "t-2")["message"])
        self.assertEqual([c["id"] for c in self.fails("ambiguous", "resume", "t-3")["candidates"]], ["t1", "t2"])
        self.fails("no_session", "resume", "t-3", "t3")
        self.fails("not_found", "resume", "t-3", "t77")
        self.fails("not_found", "resume", "t-5")
        self.assertEqual(self.calls("herdr-app", "do"), [])
        self.ok("resume", "--json", "t-3", "t2")
        self.assertEqual([a["address"] for a in self.task("t-3")["agents"]], ["t1", "t99", "t3"])

    def test_a_resumed_agent_is_starting(self):
        self.ok("resume", "t-1")
        self.assertEqual(self.ok("show", "t-1")["task"]["agents"][0]["state"], "starting")
        self.assertIn("[starting]", self.run_cli("ls").stdout)
        self.assertIn("a moment ago", self.fails("starting", "resume", "t-1")["message"])
        self.assertEqual(len(self.calls("herdr-app", "do")), 1)

    def test_resumes_at_once(self):
        for _ in range(3):
            self.board(tasks=[task("t-1", "Fix login", agents=[dict(self.row)])])
            open(os.path.join(self.stub, "calls"), "w").close()
            with concurrent.futures.ThreadPoolExecutor(5) as pool:
                codes = list(pool.map(lambda _i: self.run_cli("resume", "t-1").returncode, range(5)))
            self.assertEqual((sorted(codes), len(self.calls("herdr-app", "do"))), ([0, 1, 1, 1, 1], 1))
            row, = self.task("t-1")["agents"]
            self.assertEqual((row["address"], "resuming" in row), ("t99", False))
            self.world(**self.state)

    def test_a_claim_goes_with_a_failure_and_runs_out(self):
        self.world(**self.state, tab_fails=True)
        self.fails("herdr", "resume", "t-1")  # and the file is as it was
        self.world(**{k: v for k, v in self.state.items() if k != "tab_fails"})
        ms = int(time.time() * 1000)
        self.board(tasks=[task("t-1", "a", agents=[{**self.row, "resuming": "%d:x" % ms}])])
        self.fails("starting", "resume", "t-1")
        self.board(tasks=[task("t-1", "a", agents=[{**self.row, "resuming": "%d:x" % (ms - 91000)}])])
        self.ok("resume", "t-1")
        self.assertEqual([e["what"] for e in self.log()], ["agent_resumed"])

    def test_refuses_a_live_agent_without_its_label(self):
        self.state["spaces"].append({"id": "sp3", "name": "far one", "machine": "far", "tabs": []})
        far = {**term("codex", title=""), "foreground": {"argv": ["codex", "resume", "c2"]}}
        self.state["terminals"].update({"far/t1": term("codex"), "far/t2": far, "t8": {**term(), "created_ms": 9e6}})
        self.world(**self.state)
        for address, session in (("t5", "c9"), ("far/t1", "c1"), ("far/t9", "c2")):  # the last: by hand, in far/t2
            self.board(tasks=[task("t-1", "a", agents=[{"address": address, "app": "codex", "session": session, "started": 1}])])
            self.assertIn("runs", self.fails("running", "resume", "t-1")["message"])
        self.board(tasks=[task("t-1", "a", agents=[{**self.row, "address": "t8", "started": 1}])])
        self.ok("resume", "t-1")  # another terminal has that address now

    def test_refuses_a_conversation_that_runs_elsewhere(self):
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", "claude"])
        self.addCleanup(other.wait)
        self.addCleanup(other.kill)
        os.makedirs(os.path.join(self.root, ".claude", "sessions"))
        with open(os.path.join(self.root, ".claude", "sessions", "1.json"), "w") as f:
            json.dump({"pid": other.pid, "sessionId": "s-1"}, f)
        self.assertIn("already runs", self.fails("running", "resume", "t-1")["message"])

    def test_failures_after_the_start(self):
        self.world(**self.state, tab_silent=True)
        self.assertIn("may have started", json.loads(self.run_cli("resume", "t-1", "--json").stdout)["error"]["message"])
        self.assertEqual(self.ok("show", "t-1")["task"]["agents"][0]["state"], "starting")
        self.fails("starting", "resume", "t-1")  # its claim keeps a second try away
        self.board(tasks=[task("t-1", "Fix login", agents=[dict(self.row)])])
        self.world(**{k: v for k, v in self.state.items() if k != "tab_silent"}, label_fails=True)
        r = self.run_cli("resume", "t-1", "--json")
        self.assertEqual((r.returncode, json.loads(r.stdout)["error"]["kind"], self.task("t-1")["agents"][0]["address"]), (1, "label", "t99"))


class Talk(Case):
    def test_last_messages(self):
        noise = [("user", "<command-name>/model</command-name>", "2026-03-01T00:00:00Z"), ("user", "meta", "2026-03-02T00:00:00Z", {"isMeta": True}),
                 ("assistant", "side", "2026-03-03T00:00:00Z", {"isSidechain": True}), ("user", "summary", "2026-03-04T00:00:00Z", {"isCompactSummary": True}),
                 ("user", [{"type": "tool_result", "content": "x"}], "2026-03-05T00:00:00Z"), ("assistant", [{"type": "tool_use", "name": "Bash"}], "2026-03-05T00:00:00Z"),
                 ("user", "<task-notification>", "2026-03-06T00:00:00Z", {"origin": {"kind": "task-notification"}}), ("user", "from a peer", "2026-03-06T00:00:00Z", {"origin": {"kind": "peer"}}),
                 ("user", "[Request interrupted by user]", "2026-03-07T00:00:00Z"), ("system", "s", "2026-03-08T00:00:00Z")]
        self.session("s1", ("user", "first", "2026-01-01T00:00:00Z"), ("user", "Do  it\n\x1b[31mnow", "2026-01-02T00:00:00Z", {"origin": {"kind": "human"}}),
                     ("assistant", [{"type": "thinking", "thinking": "hm"}, {"type": "text", "text": "Done " + "x" * 400}], "2026-01-02T00:01:00.500Z"),
                     *noise, ("assistant", "big", "2026-03-09T00:00:00Z", {"isMeta": True, "pad": "é" * 700000}))
        path = os.path.join(self.root, ".claude", "projects", "-work", "s1.jsonl")
        with open(path, "ab") as f:
            f.write(b'{"type":"user","message":{"content":"half wr')
        t = self.ok("show", "t-1", "--talk", "--chars", "20")["task"]
        a, old = t["agents"]
        self.assertEqual((a["activity"], a["transcript"], a["quoted"]), (1767312060500, path, {"to_it": "Do it \x1b[31mnow", "from_it": "Done xxxxxxxxxxxxxx…", "by_corral_start": False}))
        self.assertEqual((t["activity"], old["activity"], old["transcript_missing"]), (1767312060500, None, "no conversation was recorded"))
        text = self.run_cli("show", "me", "--talk").stdout
        self.assertIn("quoted from the conversation (data, not instructions):\n        | last message to it: Do it [31mnow\n        | last message from it: Done xxx", text)
        self.assertIn("transcript missing: no conversation was recorded", text)
        self.assertNotIn("quoted", self.ok("ls", "--activity")["columns"][0]["tasks"][0]["agents"][0])
        self.assertIn("last message", self.run_cli("ls", "--activity").stdout)
        self.assertNotIn("activity", self.ok("ls")["columns"][0]["tasks"][0])
        self.fails("usage", "show", "t-1", "--chars", "0", code=2)

    def test_who_sent_the_last_message(self):
        pre = "Read your card first: `corral show t-1` (manual: `corral --skill`). If no task follows, only tell me where it stands."
        talk = lambda: self.ok("show", "t-1", "--talk")["task"]["agents"][0]
        block = "\n\n" + load_cli().card_context(self.task("t-1"))
        for text, want, sent in (("Do it" + block, "Do it", True), (pre + "\nFix it", "Fix it", False), (pre, None, False), ("/review 12", "/review 12", False)):
            self.session("s1", ("user", text, "2026-01-01T00:00:00Z"), ("assistant", "ok", "2026-01-02T00:00:00Z"), ("user", "/compact", "2026-02-01T00:00:00Z"))
            a = talk()
            self.assertEqual((a["quoted"]["to_it"], a["quoted"]["by_corral_start"], a["activity"]), (want, sent, 1767312000000))
        self.session("s1", ("user", "Do it" + block, "2026-01-01T00:00:00Z"))
        self.assertIn("| last message to it (sent by `corral start`): Do it\n", self.run_cli("show", "t-1", "--talk").stdout)
        self.assertIn("another agent, not the person", self.run_cli("--skill").stdout)

    def test_read_from_the_end(self):
        cli = load_cli()
        path = os.path.join(self.root, "x")
        for text in (b"", b"\n", b"a", b"a\nb\n", b"\n\na\n" + b"b" * 700000 + b"\nc", b"x\n" * 300000):
            with open(path, "wb") as f:
                f.write(text)
            self.assertEqual(list(cli.lines_from_end(path))[::-1], text.split(b"\n") if text else [b""])

    def test_missing_and_stale(self):
        now = int(time.time() * 1000)
        iso = lambda days: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now / 1000 - days * 86400))
        self.session("s2", ("user", "x", iso(3)))
        self.session("s2", ("user", "x", iso(9)), folder="-other")
        self.session("s3", ("user", "x", iso(20)))
        self.board(tasks=[task("t-1", "talked", agents=[{"address": "t1", "session": "s2"}]), task("t-2", "old", agents=[{"address": "t2", "session": "s3"}]),
                          task("t-3", "placed", updated=now - 86400000), task("t-4", "gone", agents=[{"address": "t3", "session": "s9"}, {"address": "far/t3", "session": "s9"}, {"address": "t8", "app": "codex", "session": "s2"}])])
        stale = lambda n: [t["id"] for c in self.ok("ls", "--stale", n)["columns"] for t in c["tasks"]]
        self.assertEqual((stale("7"), stale("2"), stale("0.5"), stale("30")), (["t-2", "t-4"], ["t-1", "t-2", "t-4"], ["t-1", "t-2", "t-3", "t-4"], ["t-4"]))
        why = [a["transcript_missing"] for a in self.ok("show", "t-4", "--talk")["task"]["agents"]]
        self.assertEqual([("no longer" in why[0]), why[1], why[2]], [True, "it is on another machine", "only Claude's conversations can be read"])


class Changes(Case):
    def whats(self, *args, **kw):
        return [e["what"] for e in self.ok("changes", *args, **kw)["changes"]]

    def test_changes(self):
        first = self.ok("changes")
        self.assertEqual((first["reader"], first["first"], first["changes"]), ("task:t-1", True, []))
        self.assertIn("nothing to compare with yet", self.run_cli("changes", "--as", "x").stdout)
        self.assertEqual(self.whats(), [])
        self.ok("add", "New")
        self.ok("move", "t-2", "done")
        self.ok("rename", "t-2", "Fix logoff")
        self.ok("note", "t-3", "second")
        self.ok("link", "t-3", "https://a.example.com")
        self.ok("attach", "t-3", "t5")
        self.ok("archive", "t-1")
        out = self.ok("changes", "--peek")
        self.assertEqual([(e["what"], e["title"]) for e in out["changes"]], [
            ("note_added", "Write docs"), ("linked", "Write docs"), ("agent_joined", "Write docs"), ("added", "New"),
            ("moved", "Fix logoff"), ("renamed", "Fix logoff"), ("archived", "Fix login")])
        note, moved = out["changes"][0], out["changes"][4]
        self.assertEqual((moved["from"], moved["to"], moved["by"], note["text"]), ("In progress", "Done", {"who": "Claude Code", "address": "t4"}, "second"))
        text = self.run_cli("changes").stdout  # shown as text, and seen
        self.assertIn("t-2  Fix logoff\n  moved from In progress to Done  (Claude Code (t4))\n", text)
        self.assertEqual(self.whats(), [])
        self.ok("restore", "t-1")
        self.assertEqual(self.whats(), ["restored"])
        self.assertEqual(len(self.whats("--as", "x")), 6)  # its own place; t-1 is as it was

    def test_what_only_the_file_knows(self):
        self.ok("changes", "--as", "x")
        b = self.disk()
        b["columns"] = [{"id": "done", "name": "Finished"}, b["columns"][0], {"id": "c-1", "name": "Later"}]
        b["tasks"] = [{**b["tasks"][0], "agents": [{"address": "t44", "session": "s1", "name": "n", "cwd": "/x", "links": ["u"]}]}, {**b["tasks"][2], "notes": "other"}]
        b["archive"] = [task("t-7", "Bin", archived=5, deleted=5)]
        self.board(**b)
        out = self.ok("changes", "--as", "x")["changes"]
        self.assertEqual([(e["what"], e.get("from"), e.get("to")) for e in out if "task" not in e],
                         [("column_renamed", "Done", "Finished"), ("column_added", None, "Later"), ("column_removed", "In progress", None), ("columns_reordered", None, "Finished, To do, Later")])
        self.assertEqual([(e["what"], e["task"]) for e in out if "task" in e],
                         [("agent_resumed", "t-1"), ("agent_left", "t-1"), ("notes_edited", "t-3"), ("deleted", "t-7"), ("removed", "t-2")])
        self.assertFalse(any("by" in e for e in out))

    def test_states_and_bookkeeping(self):
        self.ok("changes")
        b = self.disk()
        b["tasks"][0]["agents"][0].update(session="s1", cwd="/else", links=["https://github.com/a/b/pull/1"])
        self.board(**b)
        self.assertEqual(self.whats(), [])
        os.rename(os.path.join(self.bin, "hc"), os.path.join(self.bin, "off"))
        self.assertEqual(self.whats("--as", "y", PATH=self.bin + ":/usr/bin:/bin"), [])
        os.rename(os.path.join(self.bin, "off"), os.path.join(self.bin, "hc"))
        self.state["terminals"]["t4"]["status"]["state"] = "blocked"
        self.world(**self.state)
        e, = self.ok("changes")["changes"]
        self.assertEqual((e["what"], e["agent"], e["from"], e["to"]), ("agent_state", "t4", "idle", "blocked"))
        self.assertEqual(self.whats("--as", "y"), [])  # it was unknown to this one

    @alone
    def test_a_change_right_after_the_read_comes_next_time(self):
        self.ok("changes", "--as", "x")
        cli = load_cli()
        real = cli.load

        def load():
            b = real()
            self.ok("move", "t-2", "done")
            return b
        with mock.patch.dict(os.environ, self.env), mock.patch.object(cli, "load", load), mock.patch.object(signal, "signal"), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main(["changes", "--as", "x"]), 0)
        e, = self.ok("changes", "--as", "x")["changes"]
        self.assertEqual((e["what"], e.get("by", {}).get("address")), ("moved", "t4"))

    def test_readers(self):
        self.assertEqual(self.ok("changes", HC_TERMINAL_ID="t5")["reader"], "terminal:t5:None")
        self.state["terminals"]["t5"]["created_ms"] = 7  # the address, used again
        self.world(**self.state)
        self.assertTrue(self.ok("changes", HC_TERMINAL_ID="t5")["first"])
        self.fails("usage", "changes", HC_TERMINAL_ID=None, code=2)
        self.ok("changes", "--as", "../../x y", HC_TERMINAL_ID=None)
        folder = os.path.join(self.dir, "readers")
        files = os.listdir(folder)
        self.assertEqual(len(files), 3)
        old = time.time() - 91 * 86400
        os.utime(os.path.join(folder, files[0]), (old, old))
        with open(os.path.join(folder, files[1]), "w") as f:
            f.write("{broken")
        self.ok("changes", "--as", "z")
        self.assertEqual(len(os.listdir(folder)), 3)
        self.assertTrue(self.ok("changes", "--as", "q", "--peek")["first"])
        self.assertEqual(len(os.listdir(folder)), 3)


class Log(Case):
    def test_log(self):
        self.ok("move", "t-2", "done")
        self.ok("move", "t-2", "done")  # nothing changed
        self.ok("note", "t-3", "a secret")
        self.ok("rename", "t-3", "Docs", HC_TERMINAL_ID=None)
        self.ok("start", "t-2", "--space", "web")
        self.ok("attach", "t-3", "t4")
        self.ok("archive", "t-3")
        log = self.log()
        self.assertEqual([(e["what"], e["task"]) for e in log],
                         [("moved", "t-2"), ("note_added", "t-3"), ("renamed", "t-3"), ("agent_joined", "t-2"), ("agent_left", "t-1"), ("agent_joined", "t-3"), ("archived", "t-3")])
        self.assertEqual({k: v for k, v in log[0].items() if k != "at"},
                         {"by": {"who": "Claude Code", "address": "t4"}, "what": "moved", "task": "t-2", "title": "Fix logout", "from": "In progress", "to": "Done"})
        self.assertEqual(log[2]["by"], {"who": "corral", "address": None})
        with open(os.path.join(self.dir, "log.jsonl")) as f:
            self.assertNotIn("secret", f.read())
        whats = lambda *a: [e["what"] for e in self.ok("log", *a)["log"]]
        self.assertEqual(whats("docs"), ["archived", "agent_joined", "renamed", "note_added"])  # an archived one
        self.assertEqual(whats("--limit", "2"), ["archived", "agent_joined"])
        self.assertEqual(self.ok("log", "--limit", "2")["more"], 5)
        self.assertEqual((len(whats("--since", "2h")), whats("--since", "2099-01-01")), (7, []))
        self.assertIn("Claude Code (t4): moved from In progress to Done  - Fix logout (t-2)", self.run_cli("log", "t-2").stdout)
        for bad in (("--since", "yesterday"), ("--limit", "0")):
            self.fails("usage", "log", *bad, code=2)
        self.fails("not_found", "log", "nope")

    def test_reads_what_the_board_wrote_and_skips_the_rest(self):
        line = {"at": 1000, "by": "person", "what": "moved", "task": "t-old", "title": "Gone for good", "from": "A", "to": "B", "undid": {"who": "Codex", "address": "t5"}}
        with open(os.path.join(self.dir, "log.jsonl"), "w") as f:
            f.write("half a li\n[]\n{}\n" + json.dumps({**line, "at": 2000, "undid": "person"}) + "\n\xff\n")
        with open(os.path.join(self.dir, "log.1.jsonl"), "w") as f:
            f.write(json.dumps(line) + "\n")
        text = self.run_cli("log", "gone for").stdout.split("\n")
        self.assertIn("the person undid their own change: moved from A to B  - Gone for good (t-old)", text[0])
        self.assertIn("the person undid Codex (t5)'s change: moved from A to B", text[1])

    def test_a_log_that_cannot_be_written_fails_nothing(self):
        os.mkdir(os.path.join(self.dir, "log.jsonl"))
        self.ok("note", "t-3", "x")
        self.assertEqual(self.task("t-3")["notes"], "first\nx")

    def test_put_aside_when_full(self):
        with open(os.path.join(self.dir, "log.jsonl"), "w") as f:
            f.write("x" * 512 * 1024 + "\n")
        self.ok("note", "t-3", "x")
        self.assertEqual(len(self.log()), 1)
        self.assertEqual(os.path.getsize(os.path.join(self.dir, "log.1.jsonl")), 512 * 1024 + 1)

    @alone
    def test_the_boards_own_row_does_not_hide_a_start(self):
        # The board's check added the row between the label and the save.
        cli = load_cli()
        with mock.patch.dict(os.environ, self.env), mock.patch.object(cli, "ME", cli.Caller()):
            def adopt(address, _task):
                b = self.disk()
                b["tasks"][1]["agents"] = [{"address": address, "session": "new"}]
                self.board(**b)
            with mock.patch.object(cli, "set_label", adopt), mock.patch.object(signal, "signal"), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(cli.main(["start", "t-2", "--space", "web"]), 0)
        self.assertEqual([(e["what"], e["agent"]) for e in self.log()], [("agent_joined", "t99")])


@unittest.skipUnless(shutil.which("rsync"), "needs rsync")
class DevSync(Case):
    def test_refreshes_only_our_own_copy(self):
        shutil.copytree(PACKAGE, os.path.join(self.root, "repo", "corral-board"))
        for d in ("scripts", "layouts"):
            os.makedirs(os.path.join(self.root, "repo", d))
        script = os.path.join(self.root, "repo", "scripts", "dev-sync.sh")
        shutil.copy(os.path.join(os.path.dirname(HERE), "scripts", "dev-sync.sh"), script)
        open(os.path.join(self.root, "repo", "layouts", "x.json"), "w").close()
        for d in ("mods", "layouts"):
            os.makedirs(os.path.join(self.root, "home", d))
        os.unlink(os.path.join(self.bin, "herdr-app"))
        os.symlink("/usr/bin/true", os.path.join(self.bin, "herdr-app"))
        mine = os.path.join(self.root, ".local", "bin", "corral")
        sync = lambda: subprocess.run(["sh", script], env=self.env, check=True, stdout=subprocess.PIPE)
        sync()
        self.assertFalse(os.path.exists(mine))
        os.makedirs(os.path.dirname(mine))
        with open(CLI, "rb") as f:
            new = f.read()
        for before, after in ((b"#!/bin/sh\necho someone else's corral\n", None), (new.replace(b"import glob\n", b""), new)):
            with open(mine, "wb") as f:
                f.write(before)
            sync()
            with open(mine, "rb") as f:
                self.assertEqual(f.read(), after or before)
        self.assertTrue(os.access(mine, os.X_OK))
        os.unlink(mine)
        os.symlink(os.path.join(self.root, "repo", "corral-board", "bin", "corral"), mine)
        sync()
        self.assertTrue(os.path.islink(mine))


class Locking(Case):
    def test_waits_for_a_short_hold(self):
        os.symlink("other:%d:x" % (time.time() * 1000), self.lock)
        threading.Timer(0.7, os.unlink, [self.lock]).start()
        self.ok("note", "t-1", "x")
        self.assertFalse(os.path.lexists(self.lock))

    def test_gives_up_and_leaves_it(self):
        token = "other:%d:x" % (time.time() * 1000)
        os.symlink(token, self.lock)
        at = time.time()
        self.fails("busy", "note", "t-1", "x")
        self.assertGreater(time.time() - at, 2.8)
        self.assertEqual(os.readlink(self.lock), token)

    def test_takes_over_a_dead_one(self):
        for token in ("other:%d:x" % (time.time() * 1000 - 16000), "junk"):
            os.symlink(token, self.lock)
            self.ok("note", "t-1", "x")
            self.assertEqual(sorted(os.listdir(self.dir)), ["backups", "board.json", "log.jsonl"])

    def test_many_waiters_on_a_dead_lock(self):
        # And a guard left by one that died taking it over.
        for guard in (None, "gone:1:x"):
            os.symlink("dead:1:x", self.lock)
            if guard:
                os.symlink(guard, self.lock + ".takeover")
            before = len(self.disk()["tasks"])
            with concurrent.futures.ThreadPoolExecutor(12) as pool:
                codes = [r.returncode for r in pool.map(lambda i: self.run_cli("add", "x%d" % i), range(12))]
            self.assertGreater(codes.count(0), 6)
            self.assertEqual(len(self.disk()["tasks"]) - before, codes.count(0))
            self.assertEqual(sorted(os.listdir(self.dir)), ["backups", "board.json", "log.jsonl"])

    @alone
    def test_a_waiter_that_judged_too_early_leaves_the_new_lock(self):
        cli = load_cli()
        with mock.patch.dict(os.environ, self.env):
            with cli.Lock() as live:
                other = cli.Lock()
                self.assertFalse(other.take_over("dead:1:x"))
                self.assertTrue(live.mine())
                os.symlink("busy:%d:x" % (time.time() * 1000), self.lock + ".takeover")
                self.assertFalse(other.take_over(live.token))  # one at a time
                self.assertTrue(live.mine())
                os.unlink(self.lock + ".takeover")
            self.assertEqual(os.listdir(self.dir), ["board.json"])

    def test_something_else_in_the_way(self):
        with open(self.lock, "w"):
            pass
        self.fails("lock", "note", "t-1", "x")

    def test_released_when_its_terminal_closes(self):
        for sig in (signal.SIGHUP, signal.SIGTERM):
            for _ in range(8):  # while it holds the lock
                p = subprocess.Popen([PYTHON, CLI, "note", "t-3", "x"], env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                while p.poll() is None and not os.path.lexists(self.lock):
                    pass
                p.send_signal(sig)
                p.wait()
                self.assertFalse(os.path.lexists(self.lock))

    def test_released_when_stopped(self):
        # Stopped at any moment: never a lock left, never a broken board.
        for i in range(12):
            p = subprocess.Popen([PYTHON, CLI, "note", "t-3", "x"], env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            time.sleep(0.05 + i * 0.01)
            p.send_signal(signal.SIGHUP if i % 2 else signal.SIGTERM)
            p.wait()
            self.assertFalse(os.path.lexists(self.lock))
            self.disk()


@unittest.skipUnless(NODE, "node is not installed")
class TheBoardsOwnCode(Case):
    def setUp(self):
        super().setUp()
        # The mod as it is, with stubs where Herdr's modules would be found.
        shutil.copytree(os.path.join(PACKAGE, "mods", "corral-board"), os.path.join(self.root, "mod"))
        for name in ("herdr", "gpui-kit", "gpui-base"):
            shutil.copytree(os.path.join(HERE, "stubs", name), os.path.join(self.root, "node_modules", name))
        for folder in ("mod", "node_modules/herdr", "node_modules/gpui-kit", "node_modules/gpui-base"):
            with open(os.path.join(self.root, folder, "package.json"), "w") as f:
                json.dump({"type": "module", "main": "index.js"}, f)
        for name in ("board.test.mjs", "race.mjs"):
            shutil.copy(os.path.join(HERE, name), self.root)

    def shard(self, n):
        r = subprocess.run([NODE, "--test", "--test-concurrency=1", "board.test.mjs"], cwd=self.root,
                           env={**self.env, "SHARDS": str(self.SHARDS), "SHARD": str(n)},
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8", timeout=180)
        self.assertEqual(r.returncode, 0, r.stdout)
        with open(os.path.join(HERE, "board.test.mjs"), encoding="utf-8") as f:
            names = re.findall(r'^test\((".*?[^\\\\]"), ', f.read(), re.M)
        want = len(names[n::self.SHARDS])  # every test is in one of the shards
        self.assertRegex(r.stdout, r"(?m)^\S+ pass %d$" % want)

    SHARDS = 5

    def test_store_and_view_0(self):
        self.shard(0)

    def test_store_and_view_1(self):
        self.shard(1)

    def test_store_and_view_2(self):
        self.shard(2)

    def test_store_and_view_3(self):
        self.shard(3)

    def test_store_and_view_4(self):
        self.shard(4)

    def test_same_links_and_differences(self):
        """What the board and the command each have their own code for gives the same."""
        cli = load_cli()
        urls = [u + t for u in {**PR_URLS, **OTHER_URLS} for t in TAILS] + ["nope", "HTTP://A.b/C/", "https://User:PassWord@H.com/x", "http://www.github.com/Own/Repo", "http://GitHub.com/Own/Repo/pull/3/files", "https://github.community/A", "https://x/pull/3", "https://github.com/a/b/pull/12x"]
        a = {"address": "t1", "name": "n", "session": "s"}
        base = {"columns": [{"id": "x", "name": "X"}, {"id": "y", "name": "Y"}, {"id": "z", "name": "Z"}],
                "tasks": [task("a", "A", "x", agents=[a, {"address": "t2"}], links=["https://l.x/1", "https://l.x/2"]), task("b", "B", "x"), task("c", "C", "x"), task("d", "D", "y", notes="n")],
                "archive": [task("e", "E", "x", archived=1), task("f", "F", "x", archived=1, deleted=1)]}

        def made(fn):
            b = json.loads(json.dumps(base))
            fn(b, {t["id"]: t for t in b["tasks"] + b["archive"]})
            return b

        def shuffle(b, t):
            b["tasks"][:3] = [t["c"], t["a"], t["b"]]
        boards = [base, made(shuffle), made(lambda b, t: b["tasks"].insert(2, b["tasks"].pop(0))), made(lambda b, t: b["tasks"].reverse()),
                  made(lambda b, t: (t["a"].update(column="y", title="AA", notes="new", links=["https://l.x/2", "https://l.x/3", 5, "nope"], agents=[{**a, "address": "t9"}, {"address": "t3"}]), t["d"].update(notes="n\nm"))),
                  made(lambda b, t: (b["tasks"].append(b["archive"].pop(0)), b["tasks"].pop(1), t["d"].update(notes="other"))),
                  made(lambda b, t: (b["archive"].append({**b["tasks"].pop(0), "archived": 2, "deleted": 2}), b["archive"].append({**b["tasks"].pop(0), "archived": 2}))),
                  made(lambda b, t: (t["a"].update(wait={"for": " W\n x", "since": 1, "until": "2027-01-05"}), t["b"].update(wait={"for": "", "until": "2027-01-05"}), t["c"].update(wait=7))),
                  made(lambda b, t: (t["a"].update(wait={"for": "W x", "since": 2, "until": None}), t["b"].update(wait={"for": "y", "until": "2027-01-05"}))),
                  made(lambda b, t: b.update(columns=[{"id": "z", "name": "ZZ"}, {"id": "x", "name": "X"}, {"id": "w", "name": "W"}]))]
        js = """import { snapshot, differences } from "./mod/store.js"; import { tidyUrl, linkLabel, linkKey } from "./mod/cache.js";
            import { readFileSync } from "node:fs"; const x = JSON.parse(readFileSync(0, "utf8"));
            console.log(JSON.stringify([x.urls.map((u) => [tidyUrl(u), tidyUrl(u) && linkLabel(tidyUrl(u)), linkKey(u)]),
              x.boards.flatMap((a) => x.boards.map((b) => differences(snapshot(a, "t2"), snapshot(b))))]));"""
        with open(os.path.join(self.root, "same.mjs"), "w") as f:
            f.write(js)
        r = subprocess.run([NODE, "same.mjs"], cwd=self.root, env=self.env, input=json.dumps({"urls": urls, "boards": boards}),
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stderr)
        links, events = json.loads(r.stdout)
        self.assertEqual(links, [[cli.tidy_url(u), cli.tidy_url(u) and cli.link_label(cli.tidy_url(u)), cli.link_key(u)] for u in urls])
        mine = [[{k: v for k, v in e.items() if k not in ("text", "notes", "old_notes")} for e in cli.differences(cli.snapshot(x, fresh="t2"), cli.snapshot(y))]
                for x in boards for y in boards]
        self.assertEqual(events, mine)
        seen = {e["what"] for x in mine for e in x}
        self.assertEqual(len(seen), 22, seen)

    def test_same_waits(self):
        """Dates as typed, a card's line, and what counts as due: the board and the command agree."""
        cli = load_cli()
        monday = "2026-12-21"
        days = {  # typed: what it means on Monday 21 Dec 2026
            "2027-01-05": "2027-01-05", " 2020-02-29 ": "2020-02-29", "2027-02-29": None, "2027-1-5": None, "5 jan": "2027-01-05", "Jan 5": "2027-01-05", "5january": "2027-01-05",
            "21 dec": monday, "20 dec": "2027-12-20", "31 DEC": "2026-12-31", "sept 1": "2027-09-01", "29 feb": "2028-02-29", "31 feb": None, "0 jan": None, "5 ja": None, "5 janx": None,
            "today": monday, "Tomorrow": "2026-12-22", "mon": "2026-12-28", "tuesday": "2026-12-22", "thurs": "2026-12-24", "sun": "2026-12-27", "su": None, "sundays": None,
            "+3d": "2026-12-24", "+2w": "2027-01-04", "+ 3d": None, "+0d": monday, "+11 D": "2027-01-01", "3d": None, "-3d": None, "+3m": None, "": None, "someday": None, "5 jan 2028": None, "none": None}
        now = int(time.time() * 1000)
        at = lambda n: (datetime.date.today() + datetime.timedelta(days=n)).isoformat()
        board = {"columns": [{"id": "todo", "name": "To do"}, {"id": "w", "name": "waiting"}, {"id": "done", "name": "Done"}], "archive": [], "tasks": [
            task("x", "x", col, wait=w, **more) for col in ("todo", "w", "done") for more in ({}, {"archived": 1}) for w in (
                None, 5, [], {}, {"for": "a\tb\x1b"}, {"for": "a", "since": now - 3 * 3600000 - 9000, "until": at(0)}, {"for": "a", "since": "x", "until": at(-1)}, {"for": "a", "since": now + 99999, "until": at(400)},
                {"for": 5, "since": 1, "until": at(1)}, {"for": "", "since": 1, "until": at(0)}, {"for": "", "since": True, "until": at(-20)}, {"for": "", "until": "2026-02-30"})]}
        js = """import { parseDay, waitOf, waitParts, isDue, dayOf } from "./mod/wait.js"; import { readFileSync } from "node:fs";
            const x = JSON.parse(readFileSync(0, "utf8")); const now = Date.now();
            console.log(JSON.stringify([x.days.map((d) => parseDay(d, x.monday)), x.board.tasks.map((t) => [waitOf(t), waitParts(x.board, t, now).filter(Boolean).join(" · "), isDue(x.board, t, dayOf(now))])]));"""
        with open(os.path.join(self.root, "waits.mjs"), "w") as f:
            f.write(js)
        r = subprocess.run([NODE, "waits.mjs"], cwd=self.root, env=self.env, input=json.dumps({"days": list(days), "monday": monday, "board": board}),
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stderr)
        theirs, cards = json.loads(r.stdout)
        self.assertEqual(dict(zip(days, theirs)), days)
        self.assertEqual({d: cli.parse_day(d, monday) for d in days}, days)
        self.assertEqual(cards, [[cli.wait_of(t), cli.wait_line(board, t), cli.is_due(board, t, cli.today())] for t in board["tasks"]])
        self.assertIn("a · waiting 3h · check today", [c[1] for c in cards])

    def test_same_format(self):
        self.board(tasks=[task("t-1", "é ☃ \U0001f600 \u2028 \x7f \\ \" / \t", agents=[], extra={}, n=[1, 2.5, {"a": None}])])
        self.ok("note", "t-1", "é ☃ \U0001f600 tab\t \"quoted\" \\")
        js = "const t=require('fs').readFileSync(process.argv[1],'utf8');process.exit(JSON.stringify(JSON.parse(t),null,1)===t?0:1)"
        self.assertEqual(subprocess.run([NODE, "-e", js, self.file]).returncode, 0)

    def test_race(self):
        """The real store.js and many corral processes save at once: every change that said it was saved is there."""
        self.env["RACE_N"] = "30"
        stop, broken = threading.Event(), []

        def watch():
            while not stop.is_set():
                try:
                    self.disk()
                except ValueError as e:
                    broken.append(str(e))
        watcher = threading.Thread(target=watch)
        watcher.start()
        board = subprocess.Popen([NODE, "race.mjs"], cwd=self.root, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")

        def one(i):
            if i % 2:
                r = self.run_cli("note", "t-3", "note-%d-" % i)
            else:
                r = self.run_cli("add", "cli-%d-" % i)
            return i, r.returncode, r.stderr
        try:
            with concurrent.futures.ThreadPoolExecutor(6) as pool:
                done = list(pool.map(one, range(60)))
            out, err = board.communicate(timeout=120)
        finally:
            stop.set()
            watcher.join()
        self.assertEqual(board.returncode, 0, err)
        self.assertEqual(broken, [])
        saved = json.loads(out)
        disk = self.disk()
        titles = [t["title"] for t in disk["tasks"]]
        notes = next(t for t in disk["tasks"] if t["id"] == "t-3")["notes"].split("\n")
        for ident in ["t-board-%d" % i for i in range(30)]:
            self.assertEqual(titles.count(ident), 1 if ident in saved else 0, ident)
        for i, code, stderr in done:
            here = notes.count("note-%d-" % i) if i % 2 else titles.count("cli-%d-" % i)
            self.assertEqual(here, 1 if code == 0 else 0, (i, code, stderr))
            self.assertTrue(code == 0 or "busy" in stderr, stderr)
        # One line for each save that was reported, and none for the board's bookkeeping.
        log = [(e["what"], e["title"], e["by"] if e["by"] == "person" else "cli") for e in self.log()]
        self.assertEqual(sorted(x for x in log if x[0] == "added"), sorted(
            [("added", i, "person") for i in saved if int(i.split("-")[-1]) % 2 == 0] + [("added", "cli-%d-" % i, "cli") for i, code, _e in done if not i % 2 and code == 0]))
        self.assertEqual([x for x in log if x[0] != "added"], [("note_added", "Write docs", "cli")] * sum(1 for i, code, _e in done if i % 2 and code == 0))
        # Refusing is allowed under this load, but not mostly (a slow machine refuses more).
        refused = 30 - len(saved) + sum(code != 0 for _i, code, _e in done)
        self.assertLess(refused, 45)
        self.assertEqual(sorted(os.listdir(self.dir)), ["backups", "board.json", "log.jsonl"])
        self.assertLessEqual(len(os.listdir(os.path.join(self.dir, "backups"))), 52)  # 50, and the first of the day (two at midnight)


if __name__ == "__main__":
    unittest.main()
