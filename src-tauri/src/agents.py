# Coding-agent sessions on this machine, for Sheepy.
#
# Codex: which log a running Codex writes, and the model and effort of its
# latest turn. Codex records no process id. A Codex that runs its session
# itself has its log open, and that's its log. Otherwise (Codex's shared
# background server has it open) it's found the way a person would: a resumed
# session's id or label is on its command line (`codex resume <id or label>`);
# a new one is the log in the process's folder that began when the process
# did. When which one can't be told, none (for now: Sheepy asks again).
#
# Discovery: every Claude Code and Codex session running here, wherever it
# was started (a terminal app, an editor, tmux), so Sheepy can show the ones
# it didn't start. Claude Code writes ~/.claude/sessions/<pid>.json for each.
#
#   python3 agents.py locate <pid>      -> a Codex log's path (exit 1: none yet)
#   python3 agents.py models <pid>...   -> pid<TAB>model<TAB>effort<TAB>time per line
#   python3 agents.py discover          -> {"sessions": [...]} as JSON
#   python3 agents.py codex-models <codex path>
#                                       -> {"models": [{slug, name, efforts, effort}], "default": slug}
import functools, glob, json, os, re, subprocess, sys, time
from datetime import datetime, timezone

HOME = os.path.expanduser("~/.codex/sessions")
# What Codex takes for a session's id in `codex resume <id>`: its ThreadId::from_string
# (codex-rs/protocol/src/thread_id.rs:41-45, tried first at tui/src/lib.rs:826), which is
# uuid 1.20's Uuid::parse_str (src/parser.rs:147-163): 32 hex digits, or 8-4-4-4-12 ones
# with dashes, alone, in braces or after "urn:uuid:", in either case.
_DASHED = "[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}"
SESSION_ID = re.compile(r"[0-9A-Fa-f]{32}|(?:urn:uuid:)?%s|\{%s\}" % (_DASHED, _DASHED))
# ps gives a process's age in whole seconds, and some filesystems keep a file's
# time in whole seconds: a write as a process started can look up to 2 s older.
CLOCK_SLACK = 2
# What a run of this script learns of a process or of Codex's files, kept for
# the run: telling one Codex's log asks about every other Codex running.
once_per_run = functools.lru_cache(maxsize=None)
# Where Linux shows each process's folder and open files; macOS has no /proc, so
# lsof is asked there. The tests point it at a stand-in.
PROC = os.environ.get("SHEEPY_PROC", "/proc")
# The sources (threads.source) of the sessions `codex resume` resumes: its own
# and VS Code's (codex-rs/tui/src/lib.rs:769-778). An older database without the
# column (None) counts too: a label that counts when Codex's wouldn't only gives
# none more often.
RESUMABLE_SOURCES = (None, "cli", "vscode")


# ps: each column its own -o (Linux's ps reads "-o pid=,ppid=" as one
# column with the rest as its heading).
def run(*a):
    try:
        return subprocess.run(a, capture_output=True, text=True, timeout=10).stdout
    except Exception:
        return ""


def tree(root):
    kids = {}
    for line in run("ps", "-e", "-o", "pid=", "-o", "ppid=").splitlines():
        p = line.split()
        if len(p) == 2 and p[0].isdigit() and p[1].isdigit():
            kids.setdefault(int(p[1]), []).append(int(p[0]))
    out, q = [root], [root]
    for _ in range(5):
        q = [k for p in q for k in kids.get(p, [])]
        out += q
    return out


def seconds(etime):
    # ps's elapsed time: [[dd-]hh:]mm:ss
    e = etime.strip()
    days = 0
    if "-" in e:
        d, e = e.split("-", 1)
        days = int(d)
    parts = [int(x) for x in e.split(":")]
    while len(parts) < 3:
        parts.insert(0, 0)
    h, m, s = parts
    return days * 86400 + h * 3600 + m * 60 + s


@once_per_run
def cwd_of(pid):
    try:
        return os.path.realpath(os.readlink(os.path.join(PROC, str(pid), "cwd")))
    except Exception:
        pass
    for line in run("lsof", "-a", "-d", "cwd", "-p", str(pid), "-Fn").splitlines():
        if line.startswith("n"):
            return os.path.realpath(line[1:])
    return None


def when(ts):
    try:
        return datetime.fromisoformat(str(ts).replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def meta_of(path):
    try:
        with open(path) as f:
            first = json.loads(f.readline())
        return first.get("payload") if first.get("type") == "session_meta" else None
    except Exception:
        return None


def locate(root):
    """The log of the outermost Codex under process `root`, or None. Only the
    outermost is asked, whatever its answer: the processes it starts (its
    sandbox, its code-mode host, a command it runs, even another Codex) begin
    later, so their start could match another session's log. npm's node
    wrapper isn't codex-named, so the native codex under it is the outermost."""
    for pid in tree(root):
        args = run("ps", "-o", "args=", "-p", str(pid)).strip()
        if args and os.path.basename(args.split()[0]).startswith("codex"):
            return codex_log(pid, args.split())
    return None


def codex_log(pid, words):
    """The log of Codex process `pid`, whose command line is `words`, or None
    until which one it is can be told: the log it has open, else what its
    command line and the logs' times show."""
    return held_log(pid) or told_log(pid, words)


@once_per_run
def held_log(pid):
    """The log Codex process `pid` has open, or None. Codex keeps a session's
    log open while it runs (codex-rs/rollout/src/recorder.rs:1741-1743): from
    the start of a resume (:983-985), and from a new session's first write
    (:1881-1893). It's open in the process the session runs in, which is this
    one only without Codex's shared background server: that's on by default
    (codex-rs/features/src/lib.rs:1277-1281), and holds the logs of every
    session it runs. Its sub-agents' logs are left out; with two sessions' logs
    open, which is this one's can't be told from them."""
    logs = [path for path in open_files(pid) or [] if is_log(path)]
    sessions = {}
    for path in logs:
        meta = meta_of(path) or {}
        if not isinstance(meta.get("source"), dict):
            sessions.setdefault(session_id(meta.get("id")), []).append(path)
    return newest(sessions.popitem()[1]) if len(sessions) == 1 else None


def open_files(pid):
    """The paths process `pid` has open, or None when they can't be read (it
    has ended, or is another user's): /proc/<pid>/fd on Linux, else lsof."""
    if os.path.isdir(PROC):
        fd = os.path.join(PROC, str(pid), "fd")
        try:
            names = os.listdir(fd)
        except OSError:
            return None
        paths = []
        for name in names:
            try:
                paths.append(os.readlink(os.path.join(fd, name)))
            except OSError:
                pass
        return paths
    # lsof's field output: p<pid>, then f<descriptor> and n<name> for each file.
    # Every process it can see has a folder and a program, so no name means it
    # can't see this one.
    names = [line[1:] for line in run("lsof", "-n", "-P", "-p", str(pid), "-Fn").splitlines() if line.startswith("n")]
    return names or None


def is_log(path):
    """Whether `path` is one of Codex's session logs."""
    name = os.path.basename(path)
    return (name.startswith("rollout-") and name.endswith(".jsonl")
            and os.path.realpath(path).startswith(os.path.realpath(HOME) + os.sep))


def told_log(pid, words):
    """The log of Codex process `pid` by its command line, `words`, and the
    logs' times, or None until which one it is can be told."""
    session = resumed_id(words)
    if session:
        # `codex resume <id>`: that session's log, or none when it isn't here.
        return newest(session_logs(session))
    if words[1:2] == ["resume"]:
        # `codex resume <label>`, or a new Codex's prompt that begins with
        # "resume" (ps shows both the same way): a log only once it's shown
        # which session it is.
        rest = " ".join(words[2:])
        if not rest or rest.startswith("-"):
            return None  # --last or the picker: which one isn't on its command line
        ids = codex_candidates(rest)
        if ids is None or len(ids) > 1:
            return None
        if ids:
            return resumed_log(ids.pop(), pid)
        # No session has that label, so Codex wouldn't be resuming one: a
        # prompt that begins with "resume".
    elif "resume" in words[2:]:
        # Codex's options can come before its command (`codex [OPTIONS]
        # <COMMAND>`, codex-rs/cli/src/main.rs:124), so this is `codex -m o3
        # resume <label>` or a prompt with the word in it: which can't be told.
        return None
    return begun_with(pid)


def session_id(text):
    """The session id `text` is, if Codex would take it for one (SESSION_ID),
    as its logs' names hold it (lowercase, with dashes); else None."""
    if not isinstance(text, str) or not SESSION_ID.fullmatch(text):
        return None
    digits = text[len("urn:uuid:"):] if text.startswith("urn:uuid:") else text
    digits = digits.strip("{}").replace("-", "").lower()
    return "-".join((digits[:8], digits[8:12], digits[12:16], digits[16:20], digits[20:]))


def resumed_id(words):
    """The id of the session a Codex command line resumes by its id, or None."""
    at = resume_at(words)
    return session_id(words[at + 1]) if at and at + 1 < len(words) else None


def resume_at(words):
    """Where Codex's `resume` command is on a command line: right after the
    program (or `codex exec`), or after their options, since a prompt can't
    begin with "-" (codex-rs/cli/src/main.rs:124). None when it isn't there:
    "resume" anywhere else is a prompt's."""
    start = 2 if words[1:2] == ["exec"] else 1
    if "resume" not in words[start:]:
        return None
    at = words.index("resume", start)
    return at if at == start or words[start].startswith("-") else None


def session_logs(session):
    """The log files of the session with id `session`: rollout-<time>-<id>.jsonl,
    and rollout-<time>-<id>_<rollout id>.jsonl, which Codex writes once a prompt
    of it is edited (codex-rs/rollout/src/rollout_file_name.rs:62-73,
    recorder.rs:95-101)."""
    days = os.path.join(HOME, "*", "*", "*")
    return (glob.glob(os.path.join(days, "rollout-*%s.jsonl" % session))
            + glob.glob(os.path.join(days, "rollout-*%s_*.jsonl" % session)))


def newest(paths):
    """The one written last, or None."""
    return max(paths, key=os.path.getmtime) if paths else None


def resumed_log(session, pid):
    """The log of the one session Codex process `pid` could be resuming by its
    label, or None until that's shown. A new Codex's prompt can begin with
    "resume <that label>", and ps shows it the same way. The proof is that
    the session's log has been written since the process started: a resumed
    session appends to its log (codex-rs/rollout/src/recorder.rs:983-985), and
    a new one writes its own instead. A resume writes at its start only when
    the session's settings changed, else with its first turn
    (codex-rs/core/src/session/mod.rs:2045-2060), so until then it's none.
    It's none too when a log began as `pid` started, in its folder, or when
    another Codex could be that session (it wrote the log, then): which one
    this is can't be told."""
    log = newest(session_logs(session))
    start = started_at(pid)
    if not log or start is None or os.path.getmtime(log) < start - CLOCK_SLACK:
        return None
    new = begun_with(pid)
    if new and new != log:
        return None
    for other, words in other_codexes(pid):
        sessions = sessions_of(other, words)
        if sessions is None or session in sessions:
            return None
    return log


@once_per_run
def codex_processes():
    """{pid: command line words} of every outermost Codex running: not one a
    Codex started (its sandbox, a command it runs), nor Codex's shared
    background server (`codex app-server`, started apart from any terminal and
    running many sessions: codex-rs/app-server-daemon/src/backend/pid_start.rs:130-190)."""
    procs = {}
    for line in run("ps", "-e", "-o", "pid=", "-o", "ppid=", "-o", "args=").splitlines():
        p = line.split(None, 2)
        if len(p) == 3 and p[0].isdigit() and p[1].isdigit():
            procs[int(p[0])] = (int(p[1]), p[2].split())

    def is_codex(pid):
        return pid in procs and os.path.basename(procs[pid][1][0]).startswith("codex")
    found = {}
    for pid, (ppid, words) in procs.items():
        if is_codex(pid) and words[1:2] != ["app-server"] and not any(is_codex(p) for p in above(pid, procs)):
            found[pid] = words
    return found


def other_codexes(pid):
    """The outermost Codex processes other than `pid`, and their command lines."""
    return [(other, words) for other, words in codex_processes().items() if other != pid]


def sessions_of(pid, words):
    """The ids of the sessions Codex process `pid` (command line `words`) could
    be, from what shows of it: the log it has open, the id or label on its
    command line, the log begun as it started; None when it could be any."""
    held = held_log(pid)
    if held:
        return {log_session(held)}
    session = resumed_id(words)
    if session:
        return {session}
    sessions = set()
    if words[1:2] == ["resume"]:
        rest = " ".join(words[2:])
        ids = codex_candidates(rest) if rest and not rest.startswith("-") else None
        if ids is None:
            return None
        sessions |= ids
    new = begun_with(pid)
    if new:
        sessions.add(log_session(new))
    return sessions


def log_session(path):
    """The id of the session whose log `path` is."""
    return session_id((meta_of(path) or {}).get("id"))


@once_per_run
def started_at(pid):
    """When process `pid` started (a time.time()), or None."""
    elapsed = run("ps", "-o", "etime=", "-p", str(pid))
    if not elapsed.strip():
        return None
    return time.time() - seconds(elapsed)


@once_per_run
def begun_with(pid):
    """A new Codex's log: the one in process `pid`'s folder that began closest
    to when it did, not a sub-agent's (its source is an object), or None. A
    session's log begins as the session does (codex-rs/rollout/src/recorder.rs:933-941),
    so another Codex in that folder that began as close to it could be its
    own: then None."""
    start = started_at(pid)
    if start is None:
        return None
    cwd = cwd_of(pid)
    best = None
    for path in glob.glob(os.path.join(HOME, "*", "*", "*", "rollout-*.jsonl")):
        try:
            if os.path.getmtime(path) < start - 120:
                continue
        except OSError:
            continue
        meta = meta_of(path)
        if not meta or isinstance(meta.get("source"), dict):
            continue
        if cwd and meta.get("cwd") and os.path.realpath(meta["cwd"]) != cwd:
            continue
        t = when(meta.get("timestamp"))
        if t is None or t < start - 60 or t > start + 600:
            continue
        gap = abs(t - start)
        if best is None or gap < best[0]:
            best = (gap, path, t)
    if not best:
        return None
    gap, path, t = best
    for other, _ in other_codexes(pid):
        began = started_at(other)
        if began is not None and abs(t - began) <= gap + CLOCK_SLACK and cwd_of(other) == cwd:
            return None
    return path


def latest_turn(path):
    """The model and effort of the log's latest turn, and when it was."""
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 3_000_000))
            tail = f.read().decode("utf-8", "replace").splitlines()
    except Exception:
        return None
    for line in reversed(tail):
        if '"turn_context"' not in line:
            continue
        try:
            d = json.loads(line)
        except Exception:
            continue
        p = d.get("payload") or {}
        effort = p.get("effort") or ((p.get("collaboration_mode") or {}).get("settings") or {}).get("reasoning_effort")
        return p.get("model") or "", effort or "", d.get("timestamp") or ""
    return None


# What a session runs in, from the names of the processes above it.
APPS = [("iterm", "iTerm"), ("terminal", "Terminal"), ("code helper", "VS Code"), ("code", "VS Code"),
        ("cursor", "Cursor"), ("ghostty", "Ghostty"), ("wezterm", "WezTerm"), ("kitty", "kitty"),
        ("alacritty", "Alacritty"), ("warp", "Warp"), ("tmux", "tmux"), ("screen", "screen"),
        ("herdr", "herdr"), ("sshd", "ssh")]


def processes():
    """{pid: (ppid, tty, name)} for every process."""
    out = {}
    for line in run("ps", "-e", "-o", "pid=", "-o", "ppid=", "-o", "tty=", "-o", "comm=").splitlines():
        p = line.split(None, 3)
        if len(p) == 4 and p[0].isdigit() and p[1].isdigit():
            out[int(p[0])] = (int(p[1]), p[2], os.path.basename(p[3].strip()))
    return out


def above(pid, procs):
    chain = []
    seen = set()
    p = procs.get(pid, (0,))[0]
    while p and p not in seen and len(chain) < 40:
        seen.add(p)
        chain.append(p)
        p = procs.get(p, (0,))[0]
    return chain


def app_of(chain, procs):
    for p in chain:
        name = procs.get(p, (0, "", ""))[2].lower()
        for key, label in APPS:
            if name.startswith(key):
                return label
    return None


def codex_db():
    """Codex's state database (~/.codex/state_<n>.sqlite, the newest), or None."""
    dbs = glob.glob(os.path.expanduser("~/.codex/state_*.sqlite"))
    num = lambda p: int(re.sub(r"\D", "", os.path.basename(p)) or 0)
    return max(dbs, key=num) if dbs else None


def codex_tasks(limit=200):
    """Codex's own list of its tasks, as its agents view shows them: the ones
    not archived, the newest first, without the helpers it starts itself
    (guardian reviews, sub-agents: their source is a JSON object). Each
    { session, name, project, last_ts (ms), file, model, effort }. Read only;
    an older Codex without some columns, or none at all, gives what it has."""
    path = codex_db()
    if not path:
        return codex_tasks_from_files(limit)
    try:
        import sqlite3
        con = sqlite3.connect("file:%s?mode=ro" % path, uri=True, timeout=2)
        con.row_factory = sqlite3.Row
        rows = con.execute("select * from threads where archived = 0 order by updated_at desc limit ?", (limit * 2,)).fetchall()
        con.close()
    except Exception:
        # An old SQLite can't read Codex's database (its indexes need 3.8).
        return codex_tasks_from_files(limit)
    out = []
    for r in rows:
        d = dict(r)
        if str(d.get("source") or "").startswith("{"):
            continue
        name = next((d[k] for k in ("name", "title") if isinstance(d.get(k), str) and d[k].strip()), None)
        last = max(d.get("recency_at_ms") or 0, d.get("updated_at_ms") or 0, (d.get("updated_at") or 0) * 1000)
        out.append({"agent": "codex", "session": d.get("id"), "name": name, "first": d.get("first_user_message") or None,
                    "project": d.get("cwd"), "last_ts": last, "file": d.get("rollout_path"),
                    "model": d.get("model"), "effort": d.get("reasoning_effort")})
    out.sort(key=lambda t: -t["last_ts"])
    return out[:limit]


def epoch_ms(iso):
    """'2026-12-02T19:59:11.099Z' (any fraction) as ms since 1970, or 0."""
    try:
        return int(datetime.strptime(str(iso)[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp() * 1000)
    except Exception:
        return 0


def codex_tasks_from_files(limit=200):
    """Codex's tasks without its database: its session index for names (the
    latest name of each wins), its session files for the rest. Archived ones
    are moved out of sessions/, so they aren't found; its helpers' files say
    so (their source is an object). Unnamed ones are listed too."""
    names, stamps = {}, {}
    try:
        with open(os.path.expanduser("~/.codex/session_index.jsonl")) as f:
            for line in f:
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if d.get("id"):
                    if d.get("thread_name"):
                        names[d["id"]] = d["thread_name"]
                    stamps[d["id"]] = max(stamps.get(d["id"], 0), epoch_ms(d.get("updated_at")))
    except Exception:
        pass
    files = []
    for p in glob.glob(os.path.join(HOME, "*", "*", "*", "rollout-*.jsonl")):
        m = re.search(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$", p)
        if not m:
            continue
        try:
            mtime = int(os.path.getmtime(p) * 1000)
        except OSError:
            continue
        files.append((max(mtime, stamps.get(m.group(1), 0)), m.group(1), p))
    files.sort(reverse=True)
    out = []
    for last, sid, p in files:
        meta = meta_of(p) or {}
        if isinstance(meta.get("source"), dict):
            continue
        out.append({"agent": "codex", "session": sid, "name": names.get(sid), "first": None if sid in names else "Untitled task",
                    "project": meta.get("cwd"), "last_ts": last, "file": p, "model": None, "effort": None})
        if len(out) >= limit:
            break
    return out


def codex_candidates(text):
    """The ids of the sessions `codex resume <text>` could resume, where `text`
    is what follows `resume` on its command line; None when that can't be told.

    Codex resumes the one session, not archived, of its own or VS Code's
    (RESUMABLE_SOURCES: not `codex exec`'s, nor a sub-agent or review it
    started itself), whose label is exactly its session argument: its name, or,
    without one, its preview, which is usually its first message
    (codex-rs/tui/src/named_session_lookup.rs:46-53, 129-131; tui/src/lib.rs:863-871).
    ps shows that argument and any prompt after it as one line, so a session
    counts when a label of its is `text` or its first words. Its labels here:
    every name its session index has given it, its database's name, a legacy
    session's title when that isn't its first message, else its preview
    (codex-rs/thread-store/src/local/helpers.rs:131-134, 273-303). Counting a
    label Codex wouldn't only gives none more often.

    None: an entry that counts has no session's id; or Codex's database,
    which holds the previews, is there and can't be read, and no label is the
    whole of `text` (any other could be the first words of a preview there)."""
    found = []  # (session id, whether its label is the whole of text)

    def take(sid, label):
        label = " ".join(str(label or "").split())
        if label and (text == label or text.startswith(label + " ")):
            found.append((sid, text == label))
    try:
        with open(os.path.expanduser("~/.codex/session_index.jsonl")) as f:
            for line in f:
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if isinstance(d, dict):
                    take(d.get("id"), d.get("thread_name"))
    except Exception:
        pass
    rows = codex_threads()
    if rows is None and not (found and all(whole for _, whole in found)):
        return None
    unresumable = set()
    for row in rows or []:
        if row.get("archived") or row.get("source") not in RESUMABLE_SOURCES:
            unresumable.add(row.get("id"))
            continue
        for label in codex_labels(row):
            take(row.get("id"), label)
    ids = [session_id(sid) for sid, _ in found if sid not in unresumable]
    if not all(ids):
        return None
    return set(ids)


@once_per_run
def codex_threads():
    """Every row of Codex's database's threads table, each a dict of the
    columns it has (an older Codex's has no name or preview); [] without a
    database; None when it's there but can't be read: locked, damaged, or an
    SQLite before 3.8 (its partial indexes need it). Read only."""
    path = codex_db()
    if not path:
        return []
    try:
        import sqlite3
        con = sqlite3.connect("file:%s?mode=ro" % path, uri=True, timeout=2)
        con.row_factory = sqlite3.Row
        try:
            return [dict(r) for r in con.execute("select * from threads")]
        finally:
            con.close()
    except Exception:
        return None


def codex_labels(row):
    """The labels a row of Codex's threads table gives its session: its name,
    a legacy session's title when that isn't its first message, and its
    preview (else its first message) when it has no name."""
    strip = lambda v: v.strip() if isinstance(v, str) else ""
    name = strip(row.get("name"))
    title = strip(row.get("title"))
    first = strip(row.get("first_user_message"))
    labels = [name]
    if row.get("history_mode", "legacy") == "legacy" and title != first:
        labels.append(title)
    if not name:
        labels.append(strip(row["preview"]) if "preview" in row else first)
    return [label for label in labels if label]


def codex_names():
    """Codex's names for its tasks, by id: its database, else its session index."""
    names = {t["session"]: t["name"] for t in codex_tasks(500) if t["name"]}
    if names:
        return names
    try:
        with open(os.path.expanduser("~/.codex/session_index.jsonl")) as f:
            for line in f:
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if d.get("id") and d.get("thread_name"):
                    names[d["id"]] = d["thread_name"]
    except Exception:
        pass
    return names


def discover():
    procs = processes()
    found = []
    # Claude Code: its own record of each running session.
    for f in glob.glob(os.path.expanduser("~/.claude/sessions/*.json")):
        try:
            with open(f) as fh:
                d = json.load(fh)
            pid = int(d.get("pid") or 0)
        except Exception:
            continue
        if pid not in procs or d.get("kind", "interactive") != "interactive":
            continue
        sid = d.get("sessionId") or ""
        logs = glob.glob(os.path.expanduser("~/.claude/projects/*/%s.jsonl" % sid)) if sid else []
        chain = above(pid, procs)
        app = "VS Code" if str(d.get("entrypoint", "")).endswith("vscode") else app_of(chain, procs)
        found.append({"agent": "claude", "pid": pid, "ancestors": chain, "cwd": d.get("cwd"),
                      "session": sid, "log": max(logs, key=os.path.getmtime) if logs else None,
                      "title": d.get("name"), "status": d.get("status"), "app": app})
    # Codex: interactive codex processes (on a terminal), the outermost one,
    # named as Codex names the task.
    names = None
    for pid, (ppid, tty, name) in procs.items():
        if not name.startswith("codex") or tty in ("?", "??", "-", ""):
            continue
        chain = above(pid, procs)
        if any(procs.get(p, (0, "", ""))[2].startswith("codex") for p in chain):
            continue
        log = locate(pid)
        meta = meta_of(log) if log else None
        sid = (meta or {}).get("id")
        if sid and names is None:
            names = codex_names()
        found.append({"agent": "codex", "pid": pid, "ancestors": chain, "cwd": (meta or {}).get("cwd") or cwd_of(pid),
                      "session": sid, "log": log, "title": (names or {}).get(sid), "status": None,
                      "app": app_of(chain, procs)})
    return found


def codex_default():
    """The model Codex's config chooses (~/.codex/config.toml's top-level
    `model`), if it says: what a new session gets without -m."""
    try:
        with open(os.path.expanduser("~/.codex/config.toml")) as f:
            for line in f:
                s = line.strip()
                if s.startswith("["):
                    break
                m = re.match(r'model\s*=\s*"([^"]+)"', s)
                if m:
                    return m.group(1)
    except Exception:
        pass
    return None


def codex_models(codex):
    """Codex's own list of models (`codex debug models`), just what a picker
    needs: the ones it lists, with their names and reasoning efforts."""
    try:
        d = json.loads(run(codex, "debug", "models") or "{}")
    except Exception:
        d = {}
    out = []
    for m in d.get("models") or []:
        if m.get("visibility") not in (None, "list") or not m.get("slug"):
            continue
        out.append({"slug": m["slug"], "name": m.get("display_name") or m["slug"],
                    "efforts": [e.get("effort") for e in m.get("supported_reasoning_levels") or [] if e.get("effort")],
                    "effort": m.get("default_reasoning_level")})
    return out


if __name__ == "__main__":
    mode, rest = sys.argv[1], [int(a) for a in sys.argv[2:] if a.isdigit()]  # pids, for the modes that take them
    if mode == "locate":
        found = locate(rest[0]) if rest else None
        if not found:
            sys.exit(1)
        print(found)
    elif mode == "codex-models":
        print(json.dumps({"models": codex_models(sys.argv[2]) if len(sys.argv) > 2 else [], "default": codex_default()}))
    elif mode == "discover":
        print(json.dumps({"sessions": discover()}))
    elif mode == "codex-tasks":
        # Running ones carry `live` ({ pid, ancestors }), as encontra's sessions do.
        running = {s["session"]: {"pid": s["pid"], "ancestors": s["ancestors"]} for s in discover() if s["agent"] == "codex" and s["session"]}
        tasks = codex_tasks()
        for t in tasks:
            t["live"] = running.get(t["session"])
        print(json.dumps({"sessions": tasks}))
    elif mode == "models":
        for pid in rest:
            path = locate(pid)
            got = latest_turn(path) if path else None
            if got:
                print("%d\t%s\t%s\t%s" % (pid, *got))
