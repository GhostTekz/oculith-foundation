//! What went wrong in the app, kept on this computer: page readers that
//! crash, errors in the page, slow pages, high memory.
//!
//! A problem is a fixed code ("pages.worker-crash") with a few numbers and
//! fixed words, and for an error the places in the app's own code. There is
//! no room for anything else: no message text, no file name, no path, nothing
//! from a drawing. Whatever the page passes is checked here again
//! (`Problem::checked`), and what does not fit is left out.
//!
//! Lines are JSON in `logs/problems.jsonl`, written as they happen so a crash
//! right after loses nothing. The same problem over and over does not fill
//! the file: it is written at its 1st, 2nd, 5th, 10th, 20th, 50th... time,
//! with how often so far. `summarise` adds the lines up; Help > Problem
//! Report writes that to a file. Nothing here sends anything anywhere.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// The file starts over at this size; the one before is kept.
const MAX_LOG_BYTES: u64 = 1024 * 1024;
/// Different problems kept count of in one session.
const MAX_KINDS: usize = 300;
/// Problems from before the log file is known (the page readers start first).
const MAX_EARLY: usize = 32;
const MAX_FIELDS: usize = 8;
const MAX_PLACES: usize = 5;
/// The report's version.
const REPORT_FORMAT: &str = "problem-report/1";
const REPORT_NAME: &str = "problem-report.json";

type Numbers = BTreeMap<String, i64>;
type Words = BTreeMap<String, String>;

/// One problem, as the page or the app reports it.
#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Problem {
    pub code: String,
    pub numbers: Numbers,
    pub words: Words,
    /// Places in the app's own code: "renderer.js:120:14".
    pub at: Vec<String>,
}

fn is_name(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.starts_with(|c: char| c.is_ascii_lowercase())
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.'))
}

/// A place in our own code: a source file's name with a line and perhaps a column.
fn is_place(s: &str) -> bool {
    let mut parts = s.split(':');
    let file = parts.next().unwrap_or("");
    let numbers: Vec<&str> = parts.collect();
    s.len() <= 80
        && [".js", ".jsx", ".mjs", ".rs"].iter().any(|end| file.ends_with(end))
        && file.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_'))
        && (1..=2).contains(&numbers.len())
        && numbers.iter().all(|n| !n.is_empty() && n.len() <= 9 && n.bytes().all(|b| b.is_ascii_digit()))
}

impl Problem {
    pub fn new(code: &str) -> Self {
        Self { code: code.to_string(), ..Self::default() }
    }
    pub fn number(mut self, name: &str, value: i64) -> Self {
        self.numbers.insert(name.to_string(), value);
        self
    }
    pub fn word(mut self, name: &str, value: &str) -> Self {
        self.words.insert(name.to_string(), value.to_string());
        self
    }

    /// The problem with only what may be kept; None when its code is none.
    fn checked(self) -> Option<Self> {
        if !is_name(&self.code, 60) || !self.code.contains('.') {
            return None;
        }
        Some(Self {
            code: self.code,
            numbers: self.numbers.into_iter().filter(|(k, _)| is_name(k, 24)).take(MAX_FIELDS).collect(),
            words: self.words.into_iter().filter(|(k, v)| is_name(k, 24) && is_name(v, 60)).take(MAX_FIELDS).collect(),
            at: self.at.into_iter().filter(|p| is_place(p)).take(MAX_PLACES).collect(),
        })
    }
}

/// A line of the file. The numbers are the highest so far.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Line {
    ms: u64,
    session: String,
    version: String,
    code: String,
    n: u64,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    numbers: Numbers,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    words: Words,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    at: Vec<String>,
}

/// What makes two problems the same one: all but the numbers, and the day,
/// so each day has a count of its own.
type Kind = (u64, String, Words, Vec<String>);

struct Seen {
    n: u64,
    written: u64,
    numbers: Numbers,
}

struct ProblemLog {
    path: PathBuf,
    session: String,
    version: String,
    seen: BTreeMap<Kind, Seen>,
}

const DAY_MS: u64 = 86_400_000;

/// 1, 2, 5, 10, 20, 50, 100...
fn is_written_at(n: u64) -> bool {
    let mut step = n;
    while step >= 10 && step % 10 == 0 {
        step /= 10;
    }
    matches!(step, 1 | 2 | 5)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

impl ProblemLog {
    fn new(path: PathBuf, version: &str) -> Self {
        Self { path, session: format!("{}-{}", std::process::id(), now_ms()), version: version.to_string(), seen: BTreeMap::new() }
    }

    fn previous(path: &Path) -> PathBuf {
        path.with_extension("previous.jsonl")
    }

    fn note(&mut self, problem: Problem, ms: u64) {
        let Some(problem) = problem.checked() else { return };
        let kind = (ms / DAY_MS, problem.code, problem.words, problem.at);
        if !self.seen.contains_key(&kind) && self.seen.len() >= MAX_KINDS {
            return;
        }
        let seen = self.seen.entry(kind.clone()).or_insert(Seen { n: 0, written: 0, numbers: Numbers::new() });
        seen.n += 1;
        for (name, value) in problem.numbers {
            let highest = seen.numbers.entry(name).or_insert(value);
            *highest = (*highest).max(value);
        }
        if is_written_at(seen.n) {
            self.write(&kind, ms);
        }
    }

    fn write(&mut self, kind: &Kind, ms: u64) {
        let Some(seen) = self.seen.get_mut(kind) else { return };
        let line = Line {
            ms, session: self.session.clone(), version: self.version.clone(), code: kind.1.clone(), n: seen.n,
            numbers: seen.numbers.clone(), words: kind.2.clone(), at: kind.3.clone(),
        };
        let Ok(text) = serde_json::to_string(&line) else { return };
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::metadata(&self.path).map(|m| m.len()).unwrap_or(0) > MAX_LOG_BYTES {
            let previous = Self::previous(&self.path);
            let _ = fs::remove_file(&previous);
            let _ = fs::rename(&self.path, previous);
        }
        let file = OpenOptions::new().create(true).append(true).open(&self.path);
        // One write, so a line is never mixed with another process's.
        if file.and_then(|mut f| f.write_all(format!("{text}\n").as_bytes())).is_ok() {
            seen.written = seen.n;
        }
    }

    /// Write the counts that went up since they were last written.
    fn settle(&mut self) {
        let late: Vec<Kind> = self.seen.iter().filter(|(_, s)| s.written < s.n).map(|(k, _)| k.clone()).collect();
        for kind in late {
            // Its own day's last moment when that day is over.
            let ms = now_ms().min((kind.0 + 1) * DAY_MS - 1);
            self.write(&kind, ms);
        }
    }

    fn lines(&self) -> Vec<Line> {
        [Self::previous(&self.path), self.path.clone()].iter()
            .filter_map(|p| fs::read_to_string(p).ok())
            .flat_map(|text| text.lines().filter_map(|l| serde_json::from_str::<Line>(l).ok()).collect::<Vec<_>>())
            .collect()
    }
}

/// One problem over all sessions of a version (and a day, when asked by day).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Summary {
    /// Days since 1970-01-01 (UTC) of the first and last time.
    first_day: u64,
    last_day: u64,
    version: String,
    code: String,
    count: u64,
    sessions: usize,
    /// The highest of each number.
    numbers: Numbers,
    words: Words,
    at: Vec<String>,
}

/// The lines added up, the most frequent problem first.
fn summarise(lines: &[Line], by_day: bool) -> Vec<Summary> {
    // The last line of a problem in a session holds its count for the day.
    type InSession<'a> = (u64, &'a str, &'a str, &'a str, &'a Words, &'a [String]);
    let mut last: BTreeMap<InSession, &Line> = BTreeMap::new();
    for l in lines {
        let key = (l.ms / DAY_MS, l.session.as_str(), l.version.as_str(), l.code.as_str(), &l.words, l.at.as_slice());
        let kept = last.entry(key).or_insert(l);
        if l.n >= kept.n {
            *kept = l;
        }
    }
    let mut out: BTreeMap<_, (Summary, Vec<&str>)> = BTreeMap::new();
    for ((day, session, version, code, words, at), l) in last {
        let (sum, sessions) = out.entry((if by_day { day } else { 0 }, version, code, words, at)).or_insert_with(|| {
            (Summary { first_day: day, last_day: day, version: version.into(), code: code.into(), count: 0, sessions: 0, numbers: Numbers::new(), words: words.clone(), at: at.to_vec() }, Vec::new())
        });
        sum.count += l.n;
        sum.first_day = sum.first_day.min(day);
        sum.last_day = sum.last_day.max(day);
        if !sessions.contains(&session) {
            sessions.push(session);
        }
        for (name, value) in &l.numbers {
            let highest = sum.numbers.entry(name.clone()).or_insert(*value);
            *highest = (*highest).max(*value);
        }
    }
    let mut list: Vec<Summary> = out.into_values().map(|(mut s, sessions)| { s.sessions = sessions.len(); s }).collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.code.cmp(&b.code)));
    list
}

enum State {
    /// Before `start`: kept until the file is known.
    Early(Vec<(Problem, u64)>),
    Open(ProblemLog),
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(State::Early(Vec::new())))
}

fn add(state: &mut State, problem: Problem, ms: u64) {
    match state {
        State::Early(list) if list.len() < MAX_EARLY => list.push((problem, ms)),
        State::Early(_) => {}
        State::Open(log) => log.note(problem, ms),
    }
}

/// Keep a problem. Never fails and never holds up what it reports on for
/// more than one short write.
pub fn note(problem: Problem) {
    let mut state = state().lock().unwrap_or_else(|e| e.into_inner());
    add(&mut state, problem, now_ms());
}

/// Start writing to `path`; what was noted before goes in first.
pub fn start(path: PathBuf, version: &str) {
    let mut state = state().lock().unwrap_or_else(|e| e.into_inner());
    let mut log = ProblemLog::new(path, version);
    if let State::Early(list) = &mut *state {
        for (problem, ms) in list.drain(..) {
            log.note(problem, ms);
        }
    }
    *state = State::Open(log);
}

/// Keep where the app's own code panicked (its file and line, never the
/// message), then do what was done before.
pub fn watch_panics() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let place = info.location().map(|l| {
            let file = l.file().rsplit(['/', '\\']).next().unwrap_or("");
            format!("{file}:{}:{}", l.line(), l.column())
        });
        let problem = Problem { at: place.into_iter().collect(), ..Problem::new("app.panic") };
        // A panic inside the log itself holds the lock: that one is not kept.
        if let Ok(mut state) = state().try_lock() {
            add(&mut state, problem, now_ms());
        }
        before(info);
    }));
}

/// The app's memory in MB: this process and every process it started (the
/// page readers, the web page). None where it is not measured.
pub fn memory_mb() -> Option<i64> {
    let processes = processes()?;
    let mut ours = vec![std::process::id()];
    let mut i = 0;
    while i < ours.len() {
        let parent = ours[i];
        let more: Vec<u32> = processes.iter().filter(|(pid, up)| *up == parent && !ours.contains(pid)).map(|(pid, _)| *pid).collect();
        ours.extend(more);
        i += 1;
    }
    Some(ours.iter().filter_map(|pid| private_bytes(*pid)).sum::<u64>() as i64 / (1024 * 1024))
}

/// Every process as (id, its parent's id).
#[cfg(target_os = "linux")]
fn processes() -> Option<Vec<(u32, u32)>> {
    let list = fs::read_dir("/proc").ok()?.flatten()
        .filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok())
        .filter_map(|pid| {
            let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            // The name is in brackets and can hold spaces: read on after it.
            let parent = stat.rsplit_once(')')?.1.split_whitespace().nth(1)?.parse().ok()?;
            Some((pid, parent))
        }).collect();
    Some(list)
}

/// Memory of the process alone, not shared with others.
#[cfg(target_os = "linux")]
fn private_bytes(pid: u32) -> Option<u64> {
    let status = fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    let kb: u64 = status.lines().find_map(|l| l.strip_prefix("RssAnon:"))?.split_whitespace().next()?.parse().ok()?;
    Some(kb * 1024)
}

#[cfg(target_os = "windows")]
fn processes() -> Option<Vec<(u32, u32)>> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    // SAFETY: the snapshot is closed below, and the entry is a plain struct
    // whose size is set as the call asks.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut list = Vec::new();
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            list.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
        Some(list)
    }
}

#[cfg(target_os = "windows")]
fn private_bytes(pid: u32) -> Option<u64> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: the handle is checked and closed, and the counters are a plain
    // struct whose size is passed along.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut counters: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ok = K32GetProcessMemoryInfo(process, &mut counters, size);
        CloseHandle(process);
        (ok != 0).then_some(counters.PagefileUsage as u64)
    }
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn processes() -> Option<Vec<(u32, u32)>> {
    None
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn private_bytes(_pid: u32) -> Option<u64> {
    None
}

/// The memory steps worth a line, in GB.
const MEMORY_STEPS: [(i64, &str); 4] = [(12, "over-12-gb"), (8, "over-8-gb"), (5, "over-5-gb"), (3, "over-3-gb")];

fn memory_step(mb: i64) -> Option<&'static str> {
    MEMORY_STEPS.iter().find(|(gb, _)| mb >= gb * 1024).map(|(_, name)| *name)
}

/// Look at the memory once a minute; a line each time it reaches a higher step.
pub fn watch_memory() {
    if processes().is_none() {
        return;
    }
    let _ = std::thread::Builder::new().name("problem-log-memory".into()).spawn(|| {
        let mut step = None;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(60));
            let Some(mb) = memory_mb() else { continue };
            let now = memory_step(mb);
            if let Some(name) = now.filter(|_| now != step) {
                note(Problem::new("app.memory").word("level", name).number("mb", mb));
            }
            step = now;
        }
    });
}

/// A problem from the page (js/core/problem-log.js).
#[tauri::command(async)]
pub fn problem_note(problem: Problem) {
    note(problem);
}

/// Every problem in the file by day, for an edition that passes them on.
#[tauri::command(async)]
pub fn problem_days() -> Vec<Summary> {
    let mut state = state().lock().unwrap_or_else(|e| e.into_inner());
    let State::Open(log) = &mut *state else { return Vec::new() };
    log.settle();
    summarise(&log.lines(), true)
}

/// Where [`problem_report`] writes its file.
pub fn report_path() -> Option<PathBuf> {
    let state = state().lock().unwrap_or_else(|e| e.into_inner());
    let State::Open(log) = &*state else { return None };
    Some(log.path.with_file_name(REPORT_NAME))
}

/// Write the report beside the log and return its path.
#[tauri::command(async)]
pub fn problem_report() -> Result<String, String> {
    let mut state = state().lock().unwrap_or_else(|e| e.into_inner());
    let State::Open(log) = &mut *state else { return Err("The problem log is not open.".into()) };
    log.settle();
    let report = serde_json::json!({
        "format": REPORT_FORMAT,
        "about": "What went wrong in the app, added up. No drawing, file name, path or message text is in it.",
        "version": log.version,
        "os": std::env::consts::OS,
        "processor": std::env::consts::ARCH,
        "day": now_ms() / DAY_MS,
        "problems": summarise(&log.lines(), false),
    });
    let path = log.path.with_file_name(REPORT_NAME);
    let text = serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?;
    fs::write(&path, text + "\n").map_err(|e| format!("Cannot write the report: {}", e.kind()))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: u64 = 20_000 * DAY_MS + 5;

    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("problem-log-test-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            Self(dir)
        }
        fn log(&self) -> ProblemLog {
            ProblemLog::new(self.0.join("problems.jsonl"), "1.2.3")
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn nothing_from_a_drawing_or_a_path_can_be_kept() {
        let folder = Folder::new("private");
        let mut log = folder.log();
        let mut p = Problem::new("page.error").word("type", "type-error").word("file", "Smith Tower E-101.pdf").word("where", "/srv/someone/jobs")
            .word("Name", "x").number("ms", 12).number("a b", 1);
        p.at = vec!["renderer.js:12:3".into(), "/srv/someone/renderer.js:1:1".into(), "Smith Tower.pdf:1".into(), "x.js".into()];
        log.note(p, DAY);
        for code in ["Smith Tower", "", "nodot", "/etc/passwd", "a.b c"] {
            log.note(Problem::new(code), DAY);
        }
        let text = fs::read_to_string(&log.path).unwrap();
        assert_eq!(text.lines().count(), 1, "{text}");
        assert!(!text.contains("Smith") && !text.contains("someone"), "{text}");
        let line = &log.lines()[0];
        assert_eq!(line.words, Words::from([("type".into(), "type-error".into())]));
        assert_eq!(line.numbers, Numbers::from([("ms".into(), 12)]));
        assert_eq!(line.at, ["renderer.js:12:3"]);
    }

    #[test]
    fn a_problem_over_and_over_takes_a_few_lines_and_is_counted_in_full() {
        let folder = Folder::new("repeat");
        let mut log = folder.log();
        for ms in 0..1234 {
            log.note(Problem::new("page.slow").word("op", "page.render").number("ms", ms), DAY);
        }
        assert_eq!(log.lines().iter().map(|l| l.n).collect::<Vec<_>>(), [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]);
        log.settle();
        log.settle();
        assert_eq!(log.lines().len(), 11);
        let sum = summarise(&log.lines(), false);
        assert_eq!(sum.len(), 1);
        assert_eq!((sum[0].count, sum[0].sessions, sum[0].numbers["ms"]), (1234, 1, 1233));
    }

    #[test]
    fn sessions_and_days_add_up_and_a_broken_line_is_passed_over() {
        let folder = Folder::new("sum");
        for (session, day) in [("a", 0), ("b", 0), ("b", 1)] {
            let mut log = folder.log();
            log.session = session.into();
            for _ in 0..2 {
                log.note(Problem::new("pages.worker-crash"), DAY + day * DAY_MS);
            }
            fs::OpenOptions::new().append(true).open(&log.path).unwrap().write_all(b"{\"ms\":1,\n").unwrap();
        }
        let lines = folder.log().lines();
        let all = summarise(&lines, false);
        assert_eq!((all.len(), all[0].count, all[0].sessions, all[0].first_day, all[0].last_day), (1, 6, 2, 20_000, 20_001));
        assert_eq!(summarise(&lines, true).iter().map(|s| (s.first_day, s.count)).collect::<Vec<_>>(), [(20_000, 4), (20_001, 2)]);
    }

    #[test]
    fn the_file_starts_over_and_kinds_are_limited() {
        let folder = Folder::new("size");
        let mut log = folder.log();
        fs::create_dir_all(&folder.0).unwrap();
        fs::write(&log.path, vec![b'x'; MAX_LOG_BYTES as usize + 1]).unwrap();
        for i in 0..MAX_KINDS + 50 {
            log.note(Problem::new(&format!("test.kind-{i}")), DAY);
        }
        assert!(ProblemLog::previous(&log.path).exists());
        assert_eq!(log.lines().len(), MAX_KINDS);
    }

    #[test]
    fn what_happens_before_the_file_is_known_is_kept_and_a_panic_says_where() {
        // The one test of the process-wide log.
        let folder = Folder::new("global");
        note(Problem::new("pages.pool-off").word("why", "missing"));
        start(folder.0.join("problems.jsonl"), "1.2.3");
        watch_panics();
        let _ = std::thread::Builder::new().name("problem-log-test".into()).spawn(|| panic!("Smith Tower")).unwrap().join();
        let text = fs::read_to_string(folder.0.join("problems.jsonl")).unwrap();
        assert!(text.contains("pages.pool-off") && text.contains("missing"), "{text}");
        assert!(text.contains("app.panic") && text.contains("problem_log.rs:"), "{text}");
        assert!(!text.contains("Smith"), "{text}");
        let report = fs::read_to_string(problem_report().unwrap()).unwrap();
        assert!(report.contains(REPORT_FORMAT) && report.contains("app.panic"), "{report}");
        assert!(problem_days().iter().any(|s| s.code == "app.panic"));
    }

    #[test]
    fn memory_counts_the_processes_started_here() {
        assert_eq!(memory_step(2_000), None);
        assert_eq!(memory_step(3 * 1024), Some("over-3-gb"));
        assert_eq!(memory_step(9_000), Some("over-8-gb"));
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        {
            let held = vec![1u8; 64 * 1024 * 1024];
            assert!(memory_mb().unwrap() >= 60);
            assert_eq!(held[held.len() - 1], 1);
            assert!(processes().unwrap().iter().any(|(pid, _)| *pid == std::process::id()));
        }
    }
}
