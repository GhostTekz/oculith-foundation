use anyhow::{Context, Result};
use memmap2::{MmapMut, MmapOptions};
use std::fs::{File, OpenOptions};

pub const SHM_SIZE: usize = 64 * 1024 * 1024; // 64 MB per worker
pub const HEADER_SIZE: usize = 32;
/// Largest RGBA payload (bytes) that fits in the SHM region after the header.
pub const PAYLOAD_CAP: usize = SHM_SIZE - HEADER_SIZE;
/// Storage for the file is reserved in steps of this many bytes, so a run of
/// slightly larger frames does not ask the filesystem each time.
const RESERVE_STEP: usize = 1024 * 1024;

/// Check BEFORE rendering whether an RGBA bitmap of `width`x`height` px fits
/// in the SHM region, so an oversized render becomes a clean error instead of
/// a full rasterisation whose result is thrown away. The worker renders into
/// the region itself, so a bitmap that does not fit cannot be drawn at all.
/// Computed in u128 so absurd sizes cannot overflow (an overflow would panic
/// in a debug build). Non-positive sizes count as 0 bytes; PDFium rejects
/// those itself with a clean error.
pub fn ensure_bitmap_fits(width: i32, height: i32) -> Result<()> {
    let bytes = (width.max(0) as u128) * (height.max(0) as u128) * 4;
    if bytes > PAYLOAD_CAP as u128 {
        anyhow::bail!(
            "bitmap too large for SHM: {}x{} px = {} bytes > {} (cap)",
            width,
            height,
            bytes,
            PAYLOAD_CAP
        );
    }
    Ok(())
}

pub struct Shm {
    mmap: MmapMut,
    file: File,
    /// Bytes at the start of the file known to have storage behind them.
    /// They keep it for the life of the file, so each frame only reserves
    /// what lies beyond this mark.
    reserved: usize,
}

impl Shm {
    /// Build the SHM backing-file path for a given namespace + slot. The
    /// namespace is the OWNING app process id, so multiple app instances
    /// (e.g. a detached document window running as its own process) never
    /// collide on the same `pdfium-worker-*.shm` file. Main and worker must
    /// compute the SAME path — they share this helper's format.
    pub fn path_for(ns: &str, slot: u32) -> String {
        format!(
            "{}/pdfium-worker-{}-{}.shm",
            std::env::temp_dir().to_string_lossy(),
            ns,
            slot
        )
    }

    /// Create (or replace) the SHM backing file under the OS temp dir.
    /// `ns` namespaces the file by owning-process id so concurrent app
    /// instances don't clobber each other's SHM.
    pub fn create(ns: &str, slot: u32) -> Result<Self> {
        Self::create_at(&Self::path_for(ns, slot))
    }

    /// Create (or replace) the SHM backing file at `path`. The file is
    /// sparse: storage is reserved by [`Shm::frame_mut`] and
    /// [`Shm::write_bytes`] before they write.
    pub fn create_at(path: &str) -> Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(path)
            .with_context(|| format!("open SHM file {}", path))?;
        file.set_len(SHM_SIZE as u64)
            .context("set SHM file length")?;
        let mmap = unsafe {
            MmapOptions::new()
                .len(SHM_SIZE)
                .map_mut(&file)
                .context("mmap SHM file")?
        };
        Ok(Self { mmap, file, reserved: 0 })
    }

    /// The payload bytes of a `width` x `height` RGBA frame, with storage
    /// reserved for them and the header. A render writes its pixels here
    /// directly; `write_header` then publishes the size.
    ///
    /// The file is sparse, so a write through the mapping is where the
    /// filesystem would allocate its pages. With the temporary filesystem
    /// out of space or quota that write faults (SIGBUS) and kills the worker,
    /// and every respawn dies the same way. Reserving first turns a full
    /// filesystem into an error for this request.
    pub fn frame_mut(&mut self, width: i32, height: i32) -> Result<&mut [u8]> {
        ensure_bitmap_fits(width, height)?;
        let bytes = (width.max(0) as usize) * (height.max(0) as usize) * 4;
        self.reserve(HEADER_SIZE + bytes)?;
        Ok(&mut self.mmap[HEADER_SIZE..HEADER_SIZE + bytes])
    }

    /// Make sure the first `len` bytes of the file have storage, reserving
    /// only what lies past the part already reserved.
    fn reserve(&mut self, len: usize) -> Result<()> {
        if len <= self.reserved {
            return Ok(());
        }
        let end = len.next_multiple_of(RESERVE_STEP).min(SHM_SIZE);
        match reserve_storage(&self.file, self.reserved, end - self.reserved) {
            Ok(Reserved::Yes) => self.reserved = end,
            // The filesystem cannot reserve ahead of a write: frames are
            // written unreserved, as before, and it is not asked again.
            Ok(Reserved::Unsupported) => self.reserved = SHM_SIZE,
            Err(error) => anyhow::bail!("cannot reserve {} bytes of SHM in the temporary directory: {}", end, error),
        }
        Ok(())
    }

    /// Write width + height to the header for a bitmap already in the
    /// payload. Returns the payload byte count.
    ///
    /// No flush: the app maps the same file and sees these pages at once.
    /// Flushing would only write the bitmap to disk (on Windows, on every
    /// render) for no reader.
    pub fn write_header(&mut self, width: u32, height: u32) -> Result<u64> {
        let bytes = u64::from(width) * u64::from(height) * 4;
        if bytes > PAYLOAD_CAP as u64 {
            anyhow::bail!("bitmap too large for SHM: {} bytes > {} (cap)", bytes, PAYLOAD_CAP);
        }
        self.mmap[0..4].copy_from_slice(&width.to_le_bytes());
        self.mmap[4..8].copy_from_slice(&height.to_le_bytes());
        // zero-fill the rest of the header (slots 8..32 reserved)
        self.mmap[8..HEADER_SIZE].fill(0);
        Ok(bytes)
    }

    /// Write width + height to header, copy rgba into payload starting at
    /// offset HEADER_SIZE. Returns total payload bytes written.
    /// Write a byte payload (page text) after a header that marks it as
    /// such: width and height 0, and the byte length at offset 8.
    pub fn write_bytes(&mut self, bytes: &[u8]) -> Result<u64> {
        if bytes.len() > PAYLOAD_CAP {
            anyhow::bail!("text too large for SHM: {} bytes > {} (cap)", bytes.len(), PAYLOAD_CAP);
        }
        self.reserve(HEADER_SIZE + bytes.len())?;
        self.mmap[0..8].fill(0);
        self.mmap[8..16].copy_from_slice(&(bytes.len() as u64).to_le_bytes());
        self.mmap[16..HEADER_SIZE].fill(0);
        self.mmap[HEADER_SIZE..HEADER_SIZE + bytes.len()].copy_from_slice(bytes);
        Ok(bytes.len() as u64)
    }

    #[cfg(test)]
    pub fn write_bitmap(&mut self, width: u32, height: u32, rgba: &[u8]) -> Result<u64> {
        if rgba.len() > PAYLOAD_CAP {
            anyhow::bail!(
                "bitmap too large for SHM: {} bytes > {} (cap)",
                rgba.len(),
                PAYLOAD_CAP
            );
        }
        self.reserve(HEADER_SIZE + rgba.len())?;
        self.mmap[0..4].copy_from_slice(&width.to_le_bytes());
        self.mmap[4..8].copy_from_slice(&height.to_le_bytes());
        // zero-fill the rest of the header (slots 8..32 reserved)
        for i in 8..HEADER_SIZE {
            self.mmap[i] = 0;
        }
        let end = HEADER_SIZE + rgba.len();
        self.mmap[HEADER_SIZE..end].copy_from_slice(rgba);
        Ok(rgba.len() as u64)
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
enum Reserved {
    Yes,
    Unsupported,
}

/// Allocate `len` bytes of the file from `offset` without changing its
/// length. Linux only: fallocate(2) reserves the pages or blocks, so later
/// writes through the mapping cannot run out of space.
#[cfg(target_os = "linux")]
fn reserve_storage(file: &File, offset: usize, len: usize) -> std::io::Result<Reserved> {
    use std::os::fd::AsRawFd;
    loop {
        // Safety: a plain system call on a file descriptor this process owns.
        let rc = unsafe {
            libc::fallocate(file.as_raw_fd(), libc::FALLOC_FL_KEEP_SIZE, offset as libc::off_t, len as libc::off_t)
        };
        if rc == 0 {
            return Ok(Reserved::Yes);
        }
        let error = std::io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::EINTR) => continue,
            Some(libc::EOPNOTSUPP) | Some(libc::ENOSYS) => return Ok(Reserved::Unsupported),
            _ => return Err(error),
        }
    }
}

/// Elsewhere frames are written unreserved, as before: macOS has no
/// fallocate, and on Windows setting the file's length already allocates it,
/// so a full disk fails when the worker starts.
#[cfg(not(target_os = "linux"))]
fn reserve_storage(_file: &File, _offset: usize, _len: usize) -> std::io::Result<Reserved> {
    Ok(Reserved::Unsupported)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_then_read_header() {
        let path = Shm::path_for("test", 999);
        let mut shm = Shm::create("test", 999).unwrap();
        let rgba = vec![0xAB; 1000];
        let bytes = shm.write_bitmap(123, 456, &rgba).unwrap();
        assert_eq!(bytes, 1000);
        // Re-read the file from disk and verify header
        let file_bytes = std::fs::read(path).unwrap();
        assert_eq!(
            u32::from_le_bytes([file_bytes[0], file_bytes[1], file_bytes[2], file_bytes[3]]),
            123
        );
        assert_eq!(
            u32::from_le_bytes([file_bytes[4], file_bytes[5], file_bytes[6], file_bytes[7]]),
            456
        );
        assert_eq!(file_bytes[HEADER_SIZE + 500], 0xAB);
    }

    #[test]
    fn text_bytes_follow_a_header_with_their_length() {
        let path = Shm::path_for("test", 995);
        let mut shm = Shm::create("test", 995).unwrap();
        assert_eq!(shm.write_bytes(b"{\"items\":[]}").unwrap(), 12);
        let file_bytes = std::fs::read(path).unwrap();
        assert_eq!(&file_bytes[0..8], &[0; 8]);
        assert_eq!(u64::from_le_bytes(file_bytes[8..16].try_into().unwrap()), 12);
        assert_eq!(&file_bytes[HEADER_SIZE..HEADER_SIZE + 12], b"{\"items\":[]}");
        assert!(shm.write_bytes(&vec![0u8; PAYLOAD_CAP + 1]).is_err());
    }

    #[test]
    fn write_too_large_returns_err() {
        let mut shm = Shm::create("test", 998).unwrap();
        let huge = vec![0u8; SHM_SIZE];
        let r = shm.write_bitmap(1, 1, &huge);
        assert!(r.is_err());
    }

    #[test]
    fn write_accepts_exactly_the_payload_cap() {
        let mut shm = Shm::create("test", 997).unwrap();
        assert!(shm.write_bitmap(1, 1, &vec![0u8; PAYLOAD_CAP]).is_ok());
        assert!(shm.write_bitmap(1, 1, &vec![0u8; PAYLOAD_CAP + 1]).is_err());
    }

    #[test]
    fn bitmap_check_matches_payload_cap() {
        // Largest square that fits: 4095 x 4095 x 4 <= 64 MiB - 32.
        assert!(ensure_bitmap_fits(4095, 4095).is_ok());
        // 4096 x 4095 x 4 = 67_092_480 <= 67_108_832: fits.
        assert!(ensure_bitmap_fits(4096, 4095).is_ok());
        // 4096 x 4096 x 4 = 67_108_864: exactly the header (32 bytes) too big.
        let err = ensure_bitmap_fits(4096, 4096).unwrap_err().to_string();
        assert!(err.contains("too large for SHM"), "{}", err);
        assert!(err.contains("67108864 bytes > 67108832"), "{}", err);
    }

    #[test]
    fn bitmap_check_rejects_a1_at_250_percent() {
        // A1 (2384 x 1684 pt) at scale 2.5 = 5960 x 4210 px = 100_366_400 bytes.
        let err = ensure_bitmap_fits(5960, 4210).unwrap_err().to_string();
        assert!(err.contains("100366400 bytes"), "{}", err);
    }

    #[test]
    fn bitmap_check_does_not_overflow_or_panic() {
        assert!(ensure_bitmap_fits(i32::MAX, i32::MAX).is_err());
        assert!(ensure_bitmap_fits(i32::MAX, 1).is_err());
        // Non-positive sizes are left to PDFium (clean error there).
        assert!(ensure_bitmap_fits(0, 0).is_ok());
        assert!(ensure_bitmap_fits(-5, i32::MAX).is_ok());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn frames_reserve_only_past_the_reserved_part() {
        use std::os::unix::fs::MetadataExt;
        let path = Shm::path_for("test", 994);
        let mut shm = Shm::create("test", 994).unwrap();
        let allocated = || std::fs::metadata(&path).unwrap().blocks() * 512;
        assert_eq!(allocated(), 0, "the file starts sparse");
        assert_eq!(shm.frame_mut(256, 256).unwrap().len(), 256 * 256 * 4);
        assert_eq!(shm.reserved, RESERVE_STEP);
        assert!(allocated() >= RESERVE_STEP as u64);
        // A smaller frame reuses the reserved part.
        assert_eq!(shm.frame_mut(10, 10).unwrap().len(), 400);
        assert_eq!(shm.reserved, RESERVE_STEP);
        // A larger one reserves up to the next step past header + payload.
        shm.frame_mut(1024, 1024).unwrap();
        assert_eq!(shm.reserved, 5 * RESERVE_STEP);
        assert!(allocated() >= 5 * RESERVE_STEP as u64);
        assert!(shm.frame_mut(4096, 4096).is_err(), "over the payload cap");
        assert_eq!(shm.reserved, 5 * RESERVE_STEP);
        let _ = std::fs::remove_file(path);
    }

    /// With the temporary filesystem full, a frame or text that needs more
    /// storage is refused with an error; without the reservation, writing it
    /// through the mapping killed the worker with SIGBUS. Runs itself again
    /// in a private user and mount namespace (`unshare -rm`) on a 2 MiB
    /// tmpfs, so no shared filesystem is filled. Skipped where unprivileged
    /// namespaces are not allowed.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_full_filesystem_refuses_the_frame_instead_of_faulting() {
        const INNER: &str = "PDFIUM_WORKER_FULL_TMPFS";
        const NAME: &str = "shm::tests::a_full_filesystem_refuses_the_frame_instead_of_faulting";
        if let Ok(dir) = std::env::var(INNER) {
            let mut shm = Shm::create_at(&format!("{}/frame.shm", dir)).unwrap();
            // 1 MiB of the 2 MiB is reserved for a small frame and written.
            shm.frame_mut(256, 256).unwrap().fill(0xAB);
            // A 4 MiB frame does not fit: refused, nothing written.
            let error = shm.frame_mut(1024, 1024).unwrap_err().to_string();
            assert!(error.contains("No space left on device"), "{}", error);
            // Text that does not fit is refused the same way.
            let error = shm.write_bytes(&vec![b'x'; 3 << 20]).unwrap_err().to_string();
            assert!(error.contains("No space left on device"), "{}", error);
            // Frames within the reserved part still render.
            shm.frame_mut(128, 128).unwrap().fill(0xCD);
            assert_eq!(shm.write_header(128, 128).unwrap(), 128 * 128 * 4);
            return;
        }
        let dir = std::env::temp_dir().join(format!("pdfium-worker-full-tmpfs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let output = std::process::Command::new("unshare")
            .args(["-rm", "sh", "-c", r#"mount -t tmpfs -o size=2M tmpfs "$1" || exit 77; shift; exec "$@""#, "sh"])
            .arg(&dir)
            .arg(std::env::current_exe().unwrap())
            .args(["--exact", NAME, "--nocapture", "--test-threads=1"])
            .env(INNER, &dir)
            .output();
        let _ = std::fs::remove_dir(&dir);
        let output = match output {
            Ok(output) => output,
            Err(error) => {
                eprintln!("skipped: unshare not available ({})", error);
                return;
            }
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        if matches!(output.status.code(), Some(1) | Some(77)) && !stdout.contains("running 1 test") {
            eprintln!("skipped: no private namespace with a tmpfs here ({})", stderr.trim());
            return;
        }
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "inner run ended with {}\n{}\n{}",
            output.status,
            stdout,
            stderr
        );
    }

    #[test]
    fn bitmap_check_agrees_with_write_bitmap() {
        // What the pre-check accepts, write_bitmap must accept too (and v.v.).
        let mut shm = Shm::create("test", 996).unwrap();
        for (w, h) in [(4096, 4095), (4096, 4096), (2048, 8191), (2048, 8193)] {
            let pre = ensure_bitmap_fits(w, h).is_ok();
            let rgba = vec![0u8; (w as usize) * (h as usize) * 4];
            let write = shm.write_bitmap(w as u32, h as u32, &rgba).is_ok();
            assert_eq!(pre, write, "{}x{}", w, h);
        }
    }
}
