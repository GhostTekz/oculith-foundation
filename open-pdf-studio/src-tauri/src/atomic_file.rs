//! Write beside the destination, then replace it only after a complete, synced write.
use std::collections::HashSet;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use sha2::{Digest, Sha256};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

const TEMP_PREFIX: &str = ".opds-save-";
const TEMP_SUFFIX: &str = ".tmp";
/// A staged file this old is left over from a crash or a killed save.
const STALE_TEMP_AGE: Duration = Duration::from_secs(24 * 60 * 60);

struct StagedFile(PathBuf);
impl Drop for StagedFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn mismatch() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "append-mismatch: the file changed on disk")
}

pub fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_with(path, |file| file.write_all(bytes), |_| Ok(()))
}

/// The file as the caller last read or wrote it (js/pdf/disk-identity.js): its
/// length and the SHA-256 of its first `HEAD_BYTES`, of its last `TAIL_BYTES`
/// and of the blocks between (`probe_blocks`). A whole-file comparison would
/// read a large set twice on every save; these read about 130 KB whatever the
/// size. A PDF another program saved differs in length or in its last bytes
/// (the cross-reference and trailer are there); the spread blocks catch a
/// rewrite in place of the same length. Not caught: a rewrite of the same
/// length that changes only bytes outside the two ends and the blocks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Expected {
    pub len: u64,
    pub head: [u8; 32],
    pub tail: [u8; 32],
    pub probe: [u8; 32],
}

pub const HEAD_BYTES: u64 = 1024;
pub const TAIL_BYTES: u64 = 65536;
pub const PROBE_BLOCKS: u64 = 16;
pub const PROBE_BLOCK_BYTES: u64 = 4096;

/// Where the blocks between the two ends lie in a file of `len` bytes, as
/// (offset, size): nothing when the two ends cover the file; the whole middle
/// when it is at most 16 blocks long; else 16 blocks whose starts are spread
/// evenly from the end of the head to one block before the tail. The same
/// rule as `probeBlocks` in js/pdf/disk-identity.js and SourceIdentity.kt.
pub fn probe_blocks(len: u64) -> Vec<(u64, u64)> {
    let Some(middle) = len.checked_sub(HEAD_BYTES + TAIL_BYTES).filter(|m| *m > 0) else { return Vec::new() };
    if middle <= PROBE_BLOCKS * PROBE_BLOCK_BYTES {
        return vec![(HEAD_BYTES, middle)];
    }
    (0..PROBE_BLOCKS)
        .map(|i| {
            let offset = (i as u128 * (middle - PROBE_BLOCK_BYTES) as u128 / (PROBE_BLOCKS - 1) as u128) as u64;
            (HEAD_BYTES + offset, PROBE_BLOCK_BYTES)
        })
        .collect()
}

fn digest_of_hex(text: &str) -> Result<[u8; 32], String> {
    let text = text.as_bytes();
    if text.len() != 64 {
        return Err("Malformed expected digest".into());
    }
    let nibble = |c: u8| match c {
        b'0'..=b'9' => Ok(c - b'0'),
        b'a'..=b'f' => Ok(c - b'a' + 10),
        _ => Err("Malformed expected digest".to_string()),
    };
    let mut out = [0u8; 32];
    for (i, pair) in text.chunks_exact(2).enumerate() {
        out[i] = nibble(pair[0])? << 4 | nibble(pair[1])?;
    }
    Ok(out)
}

impl Expected {
    /// From the values a checked write carries in its request headers: the
    /// length in decimal, each digest as 64 lower-case hex digits.
    pub fn from_headers(len: &str, head: &str, tail: &str, probe: &str) -> Result<Self, String> {
        Ok(Self {
            len: len.parse::<u64>().map_err(|_| "Malformed expected length".to_string())?,
            head: digest_of_hex(head)?,
            tail: digest_of_hex(tail)?,
            probe: digest_of_hex(probe)?,
        })
    }

    /// Of a file's whole contents in memory (what the page computes).
    pub fn of(bytes: &[u8]) -> Self {
        let len = bytes.len() as u64;
        let head = &bytes[..len.min(HEAD_BYTES) as usize];
        let tail = &bytes[(len - len.min(TAIL_BYTES)) as usize..];
        let mut probe = Sha256::new();
        for (offset, size) in probe_blocks(len) {
            probe.update(&bytes[offset as usize..(offset + size) as usize]);
        }
        Self { len, head: Sha256::digest(head).into(), tail: Sha256::digest(tail).into(), probe: probe.finalize().into() }
    }
}

/// The start of the error a checked write refuses with; what follows names
/// how the file differs: `missing`, `not-a-file` or `content`.
pub const CHANGED_ON_DISK: &str = "changed-on-disk";

fn changed(how: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("{CHANGED_ON_DISK}: {how}"))
}

/// The metadata of the file at `path` when it still is `expected`; refuses
/// with `changed-on-disk` when it is gone, is no longer a file, or differs.
fn check_expected(path: &Path, expected: &Expected) -> io::Result<Metadata> {
    let found = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(changed("missing")),
        Err(e) => return Err(e),
    };
    if !found.is_file() {
        return Err(changed("not-a-file"));
    }
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(changed("missing")),
        Err(e) => return Err(e),
    };
    // Of the handle the bytes are read from, not of the path looked at above.
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(changed("not-a-file"));
    }
    let len = meta.len();
    if len != expected.len {
        return Err(changed("content"));
    }
    // Cut short while it was read: another program is writing it.
    let cut = |e: io::Error| if e.kind() == io::ErrorKind::UnexpectedEof { changed("content") } else { e };
    let mut buffer = vec![0u8; TAIL_BYTES as usize];
    let mut read = |file: &mut File, offset: u64, size: u64| -> io::Result<Vec<u8>> {
        file.seek(SeekFrom::Start(offset))?;
        let part = &mut buffer[..size as usize];
        file.read_exact(part).map_err(cut)?;
        Ok(part.to_vec())
    };
    let head = read(&mut file, 0, len.min(HEAD_BYTES))?;
    if <[u8; 32]>::from(Sha256::digest(&head)) != expected.head {
        return Err(changed("content"));
    }
    let tail = read(&mut file, len - len.min(TAIL_BYTES), len.min(TAIL_BYTES))?;
    if <[u8; 32]>::from(Sha256::digest(&tail)) != expected.tail {
        return Err(changed("content"));
    }
    let mut probe = Sha256::new();
    for (offset, size) in probe_blocks(len) {
        probe.update(read(&mut file, offset, size)?);
    }
    if <[u8; 32]>::from(probe.finalize()) != expected.probe {
        return Err(changed("content"));
    }
    Ok(meta)
}

/// Replace the file at `path` with `bytes`, atomically, only if it still is
/// the file the caller knows (`expected`). Checked before the new file is
/// staged, and again just before it is moved over the old one, where the file
/// must also still be the same unchanged file (length, modification time and,
/// on Unix, inode) as at the first check. A file that changed, is gone or was
/// replaced by something else is left as it is, with a `changed-on-disk`
/// error. What remains open is the moment between that last check and the
/// move: the system has no call that does both in one step.
pub fn write_checked(path: &Path, bytes: &[u8], expected: &Expected) -> io::Result<()> {
    write_checked_inner(path, bytes, expected, || {})
}

fn write_checked_inner(path: &Path, bytes: &[u8], expected: &Expected, after_stage: impl FnOnce()) -> io::Result<()> {
    let before = check_expected(path, expected)?;
    write_with(
        path,
        |file| {
            file.write_all(bytes)?;
            after_stage();
            Ok(())
        },
        |target| {
            let now = check_expected(target, expected)?;
            if same_unchanged_file(&before, &now) { Ok(()) } else { Err(changed("content")) }
        },
    )
}

/// Append `extra` to the file at `path`, atomically: the result is staged
/// beside it (current contents, then `extra`), synced, and moved over it.
/// Refuses, leaving the file as it is, unless the file still has
/// `expected_len` bytes and starts with `head` and ends with `tail` (the
/// bytes the caller built its append on), and is still the same unchanged
/// file (length, modification time and, on Unix, inode) just before the move.
pub fn append(path: &Path, expected_len: u64, head: &[u8], tail: &[u8], extra: &[u8]) -> io::Result<()> {
    append_inner(path, expected_len, head, tail, extra, || {})
}

fn append_inner(
    path: &Path,
    expected_len: u64,
    head: &[u8],
    tail: &[u8],
    extra: &[u8],
    after_copy: impl FnOnce(),
) -> io::Result<()> {
    if head.len() as u64 > expected_len || tail.len() as u64 > expected_len {
        return Err(mismatch());
    }
    let mut source = match File::open(path) {
        Ok(source) => source,
        // Gone: not the file the append was built on.
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(mismatch()),
        Err(e) => return Err(e),
    };
    let before = source.metadata()?;
    if before.len() != expected_len {
        return Err(mismatch());
    }
    let mut buffer = vec![0u8; head.len().max(tail.len())];
    source.read_exact(&mut buffer[..head.len()])?;
    if &buffer[..head.len()] != head {
        return Err(mismatch());
    }
    source.seek(SeekFrom::Start(expected_len - tail.len() as u64))?;
    source.read_exact(&mut buffer[..tail.len()])?;
    if &buffer[..tail.len()] != tail {
        return Err(mismatch());
    }
    write_with(
        path,
        |file| {
            // Stream the current contents instead of holding a second copy in memory.
            source.seek(SeekFrom::Start(0))?;
            if io::copy(&mut (&mut source).take(expected_len), file)? != expected_len {
                return Err(mismatch());
            }
            file.write_all(extra)?;
            after_copy();
            Ok(())
        },
        |target| {
            let now = fs::metadata(target)?;
            if same_unchanged_file(&before, &now) { Ok(()) } else { Err(mismatch()) }
        },
    )
}

fn same_unchanged_file(before: &Metadata, now: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.dev() != now.dev() || before.ino() != now.ino() {
            return false;
        }
    }
    before.len() == now.len() && before.modified().ok() == now.modified().ok()
}

fn write_with(
    path: &Path,
    write_bytes: impl FnOnce(&mut File) -> io::Result<()>,
    before_replace: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    // Follow existing symlinks, like an ordinary write, instead of replacing the link.
    let target = match fs::canonicalize(path) {
        Ok(target) => target,
        // Not there yet, or a drive that cannot resolve paths (some network,
        // RAM and virtual drives): write to the path as given.
        Err(_) => path.to_path_buf(),
    };
    let original = match fs::metadata(&target) {
        Ok(meta) => {
            if !meta.is_file() || meta.permissions().readonly() {
                return Err(io::Error::new(io::ErrorKind::PermissionDenied, "Destination is not a writable file"));
            }
            // Check write permission without truncating the original.
            OpenOptions::new().write(true).open(&target)?;
            Some(meta)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let parent = target.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let (staged, mut file) = loop {
        let serial = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let temp = parent.join(format!("{TEMP_PREFIX}{}-{}{TEMP_SUFFIX}", std::process::id(), serial));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            // Replacing: private until the original's owner and mode are copied.
            // New: the mode an ordinary new file gets (0666 less the umask).
            options.mode(if original.is_some() { 0o600 } else { 0o666 });
        }
        match options.open(&temp) {
            Ok(file) => break (StagedFile(temp), file),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    };
    // Close the handle before cleanup or rename, including on Windows error paths.
    let result = (|| {
        write_bytes(&mut file)?;
        if let Some(meta) = &original {
            copy_owner(&file, meta);
            // After the owner: a change of owner can clear set-id bits.
            file.set_permissions(meta.permissions())?;
        }
        file.sync_all()
    })();
    drop(file);
    result?;
    before_replace(&target)?;
    replace(&staged.0, &target)?;
    sync_directory(parent);
    sweep_stale_temps_once(parent);
    Ok(())
}

/// Give the staged file the original's owner and group where this process
/// may (its own files, or any as root); otherwise at least the group.
#[cfg(unix)]
fn copy_owner(file: &File, meta: &Metadata) {
    use std::os::unix::fs::{fchown, MetadataExt};
    if fchown(file, Some(meta.uid()), Some(meta.gid())).is_err() {
        let _ = fchown(file, None, Some(meta.gid()));
    }
}

#[cfg(not(unix))]
fn copy_owner(_file: &File, _meta: &Metadata) {}

/// Make the rename itself durable: sync the directory entry (Unix).
fn sync_directory(dir: &Path) {
    #[cfg(unix)]
    if let Ok(handle) = File::open(dir) {
        // Some file systems refuse to sync a directory; the data is synced already.
        let _ = handle.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

/// Remove staged files that a crashed or killed save left in `dir`, once per
/// directory per run. Only old ones from other processes: a save running now
/// in another instance keeps its file.
fn sweep_stale_temps_once(dir: &Path) {
    static SWEPT: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);
    {
        let Ok(mut swept) = SWEPT.lock() else { return };
        if !swept.get_or_insert_with(HashSet::new).insert(dir.to_path_buf()) {
            return;
        }
    }
    sweep_stale_temps(dir, STALE_TEMP_AGE);
}

fn sweep_stale_temps(dir: &Path, older_than: Duration) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let own = format!("{TEMP_PREFIX}{}-", std::process::id());
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.starts_with(TEMP_PREFIX) || !name.ends_with(TEMP_SUFFIX) || name.starts_with(&own) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let old = meta.modified().ok().and_then(|m| now.duration_since(m).ok()).is_some_and(|age| age >= older_than);
        if meta.is_file() && old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Move the staged file over the destination. A failed replacement must leave
/// the old destination intact, including on Windows when another process has
/// it open without delete sharing. The caller can retry after that process
/// releases the file; copying over it here could truncate the only good PDF.
fn replace(staged: &Path, target: &Path) -> io::Result<()> {
    let mut attempt = 0;
    loop {
        match fs::rename(staged, target) {
            Ok(()) => return Ok(()),
            Err(e) if cfg!(windows) && e.kind() == io::ErrorKind::PermissionDenied && target.is_file() => {
                if attempt == 4 { return Err(e); }
                std::thread::sleep(std::time::Duration::from_millis(25 << attempt));
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("opds-atomic-test-{}-{}", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    #[test]
    fn creates_and_replaces_file() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        write(&path, b"original").unwrap();
        write(&path, b"complete replacement").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"complete replacement");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn append_adds_bytes_and_refuses_a_changed_file() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        fs::write(&path, b"original").unwrap();
        append(&path, 8, b"orig", b"nal", b"+more").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"original+more");
        assert!(append(&path, 8, b"orig", b"nal", b"+x").is_err());
        assert!(append(&path, 13, b"orix", b"ore", b"+x").is_err());
        assert!(append(&path, 13, b"original+more+", b"", b"+x").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original+more");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn append_refuses_a_file_changed_while_it_was_staged() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        fs::write(&path, b"original").unwrap();
        // Another program writes the file between the copy and the move.
        let result = append_inner(&path, 8, b"orig", b"nal", b"+more", || {
            fs::write(&path, b"original and more from elsewhere").unwrap();
        });
        assert!(result.unwrap_err().to_string().contains("append-mismatch"));
        assert_eq!(fs::read(&path).unwrap(), b"original and more from elsewhere");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
        // Replaced by a file of the same length (another inode): refused too.
        let result = append_inner(&path, 32, b"orig", b"where", b"+x", || {
            let other = dir.0.join("other.pdf");
            fs::write(&other, b"original and more from elsewhere").unwrap();
            fs::rename(&other, &path).unwrap();
        });
        assert!(result.is_err());
    }

    fn refusal(result: io::Result<()>) -> String {
        result.unwrap_err().to_string()
    }

    /// Bytes that differ from place to place, standing in for a drawing.
    fn drawing(len: usize) -> Vec<u8> {
        let mut x: u32 = 5;
        (0..len).map(|_| { x = x.wrapping_mul(1103515245).wrapping_add(12345); (x >> 24) as u8 }).collect()
    }

    #[test]
    fn probe_blocks_follow_the_shared_rule() {
        // The two ends cover the file: nothing between.
        assert!(probe_blocks(0).is_empty());
        assert!(probe_blocks(66_560).is_empty());
        // A short middle is one block, whole.
        assert_eq!(probe_blocks(66_561), vec![(1024, 1)]);
        assert_eq!(probe_blocks(66_560 + 65_536), vec![(1024, 65_536)]);
        // Longer: 16 blocks of 4 KB, the first after the head, the last ending at the tail.
        let blocks = probe_blocks(66_560 + 65_537);
        assert_eq!(blocks.len(), 16);
        assert_eq!(blocks[0], (1024, 4096));
        assert_eq!(blocks[15], (1024 + 65_537 - 4096, 4096));
        // The values js/pdf/disk-identity.js gives for a 1 GB set.
        let blocks = probe_blocks(1_000_000_000);
        assert_eq!((blocks[0], blocks[1], blocks[15]), ((1024, 4096), (66_662_980, 4096), (999_930_368, 4096)));
        assert_eq!(blocks.iter().map(|b| b.1).sum::<u64>() + HEAD_BYTES + TAIL_BYTES, 132_096);
    }

    #[test]
    fn the_expectation_is_read_from_the_request_headers() {
        let bytes = drawing(300_000);
        let hex = |d: [u8; 32]| d.iter().map(|b| format!("{b:02x}")).collect::<String>();
        let of = Expected::of(&bytes);
        let read = Expected::from_headers("300000", &hex(of.head), &hex(of.tail), &hex(of.probe)).unwrap();
        assert_eq!(read, of);
        // The digest of the empty input, as every SHA-256 gives it.
        assert_eq!(hex(Expected::of(b"").probe), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        let good = hex(of.head);
        for (len, head) in [("", good.as_str()), ("-1", &good), ("12x", &good), ("300000", ""), ("300000", &good[..63]),
            ("300000", &good.to_uppercase().replace(|c: char| c.is_ascii_digit(), "A")), ("300000", &format!("{}g", &good[..63]))] {
            assert!(Expected::from_headers(len, head, &good, &good).is_err(), "{len:?} {head:?}");
        }
    }

    #[test]
    fn checked_write_replaces_an_unchanged_file_with_exactly_the_bytes() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        for len in [0usize, 1, 300, 1024, 66_560, 66_561, 140_000, 300_000] {
            let opened = drawing(len);
            fs::write(&path, &opened).unwrap();
            write_checked(&path, b"the new version", &Expected::of(&opened)).unwrap();
            assert_eq!(fs::read(&path).unwrap(), b"the new version", "{len} bytes");
            assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
        }
        // The same bytes an unchecked write leaves.
        let plain = dir.0.join("plain.pdf");
        write(&plain, b"the new version").unwrap();
        assert_eq!(fs::read(&plain).unwrap(), fs::read(&path).unwrap());
    }

    #[test]
    fn checked_write_refuses_a_file_changed_since_it_was_read() {
        let opened = drawing(300_000);
        let flip = |at: usize| { let mut b = opened.clone(); b[at] ^= 0xff; b };
        let block_5 = probe_blocks(300_000)[5].0 as usize;
        let cases: Vec<(&str, Vec<u8>)> = vec![
            ("larger", [opened.as_slice(), b"\n% a colleague saved more\n"].concat()),
            ("smaller", opened[..290_000].to_vec()),
            ("same size, other end", flip(299_990)),
            ("same size, other start", flip(12)),
            ("same size, other bytes in a block between", flip(block_5 + 100)),
            ("same size, first byte of the tail", flip(300_000 - 65_536)),
        ];
        for (name, theirs) in cases {
            let dir = TestDir::new();
            let path = dir.0.join("document.pdf");
            fs::write(&path, &theirs).unwrap();
            let said = refusal(write_checked(&path, b"mine", &Expected::of(&opened)));
            assert_eq!(said, "changed-on-disk: content", "{name}");
            assert_eq!(fs::read(&path).unwrap(), theirs, "{name}: their file is as they left it");
            assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1, "{name}: nothing staged is left");
        }
    }

    #[test]
    fn checked_write_refuses_a_file_that_is_gone_or_no_longer_a_file() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        let opened = Expected::of(b"as it was opened");
        // Deleted, renamed or moved away: not written back under the old name.
        assert_eq!(refusal(write_checked(&path, b"mine", &opened)), "changed-on-disk: missing");
        assert!(!path.exists());
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
        // A folder now has its name.
        fs::create_dir(&path).unwrap();
        fs::write(path.join("keep"), b"untouched").unwrap();
        assert_eq!(refusal(write_checked(&path, b"mine", &opened)), "changed-on-disk: not-a-file");
        assert_eq!(fs::read(path.join("keep")).unwrap(), b"untouched");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn checked_write_refuses_a_file_changed_while_the_new_one_was_staged() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        let opened = b"as it was opened";
        let expected = Expected::of(opened);
        // Another program saves between the first check and the move.
        fs::write(&path, opened).unwrap();
        let result = write_checked_inner(&path, b"mine", &expected, || {
            fs::write(&path, b"as it was opened, and more").unwrap();
        });
        assert_eq!(refusal(result), "changed-on-disk: content");
        assert_eq!(fs::read(&path).unwrap(), b"as it was opened, and more");
        // Deleted meanwhile.
        fs::write(&path, opened).unwrap();
        let result = write_checked_inner(&path, b"mine", &expected, || fs::remove_file(&path).unwrap());
        assert_eq!(refusal(result), "changed-on-disk: missing");
        assert!(!path.exists());
        // Replaced by another file with the very same contents (another
        // inode on Unix; a modification time that moved): not the file that
        // was checked, so refused as well.
        fs::write(&path, opened).unwrap();
        let before = fs::metadata(&path).unwrap();
        let result = write_checked_inner(&path, b"mine", &expected, || {
            let other = dir.0.join("other.pdf");
            fs::write(&other, opened).unwrap();
            let later = before.modified().unwrap() + Duration::from_secs(2);
            OpenOptions::new().write(true).open(&other).unwrap().set_modified(later).unwrap();
            fs::rename(&other, &path).unwrap();
        });
        assert_eq!(refusal(result), "changed-on-disk: content");
        assert_eq!(fs::read(&path).unwrap(), opened);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn checked_write_misses_only_a_same_length_change_outside_the_ends_and_the_blocks() {
        // The stated limit of the check, kept visible: of a 300 KB file,
        // about 130 KB is read; a byte between two blocks is not.
        let opened = drawing(300_000);
        let blocks = probe_blocks(300_000);
        let between = (blocks[5].0 + blocks[5].1) as usize + 10;
        assert!(between < blocks[6].0 as usize);
        let mut theirs = opened.clone();
        theirs[between] ^= 0xff;
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        fs::write(&path, &theirs).unwrap();
        write_checked(&path, b"mine", &Expected::of(&opened)).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"mine");
    }

    #[test]
    fn a_large_file_is_checked_by_reading_little_of_it() {
        // 64 MB, sparse: the check agrees with the digests of the whole
        // contents, and a change in one of the blocks is seen.
        let dir = TestDir::new();
        let path = dir.0.join("set.pdf");
        let len = 64 * 1024 * 1024u64;
        let file = File::create(&path).unwrap();
        file.set_len(len).unwrap();
        let zeros = vec![0u8; len as usize];
        let expected = Expected::of(&zeros);
        drop(zeros);
        check_expected(&path, &expected).unwrap();
        let mut file = OpenOptions::new().write(true).open(&path).unwrap();
        file.seek(SeekFrom::Start(probe_blocks(len)[9].0 + 7)).unwrap();
        file.write_all(b"x").unwrap();
        drop(file);
        assert_eq!(check_expected(&path, &expected).unwrap_err().to_string(), "changed-on-disk: content");
    }

    #[cfg(unix)]
    #[test]
    fn checked_write_leaves_a_file_it_may_not_write() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        fs::write(&path, b"as it was opened").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
        let error = write_checked(&path, b"mine", &Expected::of(b"as it was opened")).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert!(!error.to_string().contains(CHANGED_ON_DISK));
        assert_eq!(fs::read(&path).unwrap(), b"as it was opened");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn append_refuses_a_file_that_is_gone() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        assert!(refusal(append(&path, 8, b"orig", b"nal", b"+more")).contains("append-mismatch"));
        assert!(!path.exists());
    }

    #[test]
    fn partial_write_keeps_original_and_removes_temp() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        fs::write(&path, b"original").unwrap();
        let result = write_with(&path, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::new(io::ErrorKind::Other, "simulated full disk"))
        }, |_| Ok(()));
        assert!(result.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn failed_replacement_keeps_destination_and_removes_temp() {
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        let result = write_with(&path, |file| {
            file.write_all(b"replacement")?;
            fs::create_dir(&path)?;
            fs::write(path.join("keep"), b"untouched")
        }, |_| Ok(()));
        assert!(result.is_err());
        assert_eq!(fs::read(path.join("keep")).unwrap(), b"untouched");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn sweeps_only_old_temps_of_other_processes() {
        let dir = TestDir::new();
        let old = dir.0.join(".opds-save-1-1.tmp");
        let fresh = dir.0.join(".opds-save-1-2.tmp");
        let other = dir.0.join("notes.tmp");
        for p in [&old, &fresh, &other] {
            fs::write(p, b"x").unwrap();
        }
        let long_ago = SystemTime::now() - Duration::from_secs(3 * 24 * 60 * 60);
        for p in [&old, &other] {
            OpenOptions::new().write(true).open(p).unwrap().set_modified(long_ago).unwrap();
        }
        write(&dir.0.join("document.pdf"), b"saved").unwrap();
        assert!(!old.exists());
        assert!(fresh.exists());
        assert!(other.exists());
    }

    #[cfg(windows)]
    #[test]
    fn held_file_keeps_original_when_replacement_is_denied() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        const FILE_SHARE_WRITE: u32 = 2;
        let dir = TestDir::new();
        let path = dir.0.join("document.pdf");
        fs::write(&path, b"original").unwrap();
        let _viewer = OpenOptions::new().read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE).open(&path).unwrap();
        assert!(write(&path, b"replacement").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn preserves_symlink_and_permissions() {
        use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
        let dir = TestDir::new();
        let target = dir.0.join("original.pdf");
        let link = dir.0.join("link.pdf");
        fs::write(&target, b"old").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).unwrap();
        let before = fs::metadata(&target).unwrap();
        symlink(&target, &link).unwrap();
        write(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read(&target).unwrap(), b"new");
        let after = fs::metadata(&target).unwrap();
        assert_eq!(after.permissions().mode() & 0o7777, 0o640);
        assert_eq!((after.uid(), after.gid()), (before.uid(), before.gid()));
        // A wider mode is kept too, not narrowed to the staging mode.
        fs::set_permissions(&target, fs::Permissions::from_mode(0o664)).unwrap();
        write(&target, b"newer").unwrap();
        assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o7777, 0o664);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn new_file_gets_the_umask_mode_not_the_staging_mode() {
        use std::os::unix::fs::PermissionsExt;
        let status = fs::read_to_string("/proc/self/status").unwrap();
        let umask = status.lines().find_map(|l| l.strip_prefix("Umask:"))
            .map(|v| u32::from_str_radix(v.trim(), 8).unwrap()).unwrap();
        let dir = TestDir::new();
        let path = dir.0.join("new.pdf");
        write(&path, b"fresh").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o666 & !umask);
    }
}
