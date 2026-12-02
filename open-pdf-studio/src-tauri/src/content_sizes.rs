//! The compressed content-stream bytes of one page, read without loading the
//! whole document.
//!
//! `lopdf::Document::load` parses every object of the file and copies every
//! stream into memory: on a set of a gigabyte of scanned sheets that is
//! seconds and several gigabytes, for one number per page. Here only the
//! cross-reference tables, the trailer, the page tree nodes on the way to the
//! page and the page's own content streams are read, through lopdf's own
//! object parser over the file bytes (a memory map pages in only what is
//! touched). The sum is the one a whole-document load gives: the streams are
//! parsed by the same parser.
//!
//! Only files with classic cross-reference tables are read this way (any
//! number of incremental updates). A cross-reference stream, a hybrid file,
//! an encrypted file, a stream whose length cannot be read, or any object
//! that does not parse gives `None`, and the caller loads the whole document
//! as before.

use std::collections::HashSet;

use lopdf::xref::{Xref, XrefEntry, XrefType};
use lopdf::{Document, Object, ObjectId, Reader};

/// Nesting of page tree nodes followed at most (as lopdf's page iterator).
const PAGE_TREE_DEPTH_LIMIT: usize = 256;
/// References followed from one reference at most.
const MAX_DEREFERENCE: usize = 32;

/// The summed compressed length of the content streams of page `page_index`
/// (0-based, in page tree order), or `None` when this reader does not follow
/// the file (see the module documentation).
pub fn page_content_size(bytes: &[u8], page_index: usize) -> Option<u64> {
    if !bytes.starts_with(b"%PDF-") {
        return None;
    }
    let (xref, root) = cross_reference(bytes)?;
    let limit = xref.entries.len();
    let mut document = Document::new();
    document.reference_table = xref;
    let reader = Reader { buffer: bytes, document };
    let get = |id: ObjectId| -> Option<Object> {
        let mut id = id;
        for _ in 0..MAX_DEREFERENCE {
            match reader.get_object(id, &mut HashSet::new()).ok()? {
                Object::Reference(next) => id = next,
                object => return Some(object),
            }
        }
        None
    };
    let page_id = nth_page(&get, root, page_index, limit)?;
    let page = get(page_id)?;
    let page = page.as_dict().ok()?;
    let ids: Vec<ObjectId> = match page.get(b"Contents") {
        Err(_) => return Some(0),
        Ok(Object::Reference(id)) => vec![*id],
        Ok(Object::Array(items)) => items.iter().filter_map(|o| o.as_reference().ok()).collect(),
        Ok(_) => Vec::new(),
    };
    let mut total = 0u64;
    for id in ids {
        match get(id)? {
            // A stream whose /Length could not be read here has no content
            // yet: a whole-document load finds its end another way.
            Object::Stream(s) if s.start_position.is_some() => return None,
            Object::Stream(s) => total += s.content.len() as u64,
            _ => {}
        }
    }
    Some(total)
}

/// The page tree walked as lopdf's page iterator walks it: kids in order, a
/// kid of /Type /Page is a page, one of /Type /Pages is descended into.
fn nth_page(get: &dyn Fn(ObjectId) -> Option<Object>, root: ObjectId, n: usize, limit: usize) -> Option<ObjectId> {
    let catalog = get(root)?;
    let pages = catalog.as_dict().ok()?.get(b"Pages").ok()?.as_reference().ok()?;
    let kids_of = |id: ObjectId| -> Vec<Object> {
        get(id)
            .and_then(|node| node.as_dict().ok().and_then(|d| d.get(b"Kids").ok()).and_then(|k| k.as_array().ok()).cloned())
            .unwrap_or_default()
    };
    let mut stack: Vec<(Vec<Object>, usize)> = vec![(kids_of(pages), 0)];
    let mut budget = limit;
    let mut seen = 0usize;
    while let Some((kids, at)) = stack.last_mut() {
        if *at >= kids.len() {
            stack.pop();
            continue;
        }
        let kid = kids[*at].clone();
        *at += 1;
        if budget == 0 {
            return None;
        }
        budget -= 1;
        let Ok(kid_id) = kid.as_reference() else { continue };
        let Some(node) = get(kid_id) else { continue };
        let Ok(dict) = node.as_dict() else { continue };
        match dict.type_name() {
            Ok("Page") => {
                if seen == n {
                    return Some(kid_id);
                }
                seen += 1;
            }
            Ok("Pages") => {
                if stack.len() < PAGE_TREE_DEPTH_LIMIT {
                    stack.push((kids_of(kid_id), 0));
                }
            }
            _ => {}
        }
    }
    None
}

/// The merged cross-reference tables (the newest entry of an object wins)
/// and the catalog of the newest trailer.
fn cross_reference(bytes: &[u8]) -> Option<(Xref, ObjectId)> {
    let mut at = xref_start(bytes)?;
    let mut xref = Xref::new(0, XrefType::CrossReferenceTable);
    let mut root = None;
    let mut seen = HashSet::new();
    loop {
        if !seen.insert(at) || at >= bytes.len() {
            return None;
        }
        let (entries, trailer) = xref_table(bytes, at)?;
        let trailer = Trailer::read(trailer)?;
        if trailer.hybrid || trailer.encrypted {
            return None;
        }
        for (id, entry) in entries {
            xref.entries.entry(id).or_insert(entry);
        }
        if root.is_none() {
            root = Some(trailer.root?);
        }
        match trailer.prev {
            Some(prev) => at = prev,
            None => break,
        }
    }
    xref.size = xref.max_id() + 1;
    Some((xref, root?))
}

/// The offset after the last `startxref` near the end of the file.
fn xref_start(bytes: &[u8]) -> Option<usize> {
    let tail_from = bytes.len().saturating_sub(1024);
    let tail = &bytes[tail_from..];
    let key = b"startxref";
    let pos = tail.windows(key.len()).rposition(|w| w == key)?;
    let mut i = tail_from + pos + key.len();
    i = skip_space(bytes, i);
    let (value, _) = read_uint(bytes, i)?;
    usize::try_from(value).ok()
}

/// One classic cross-reference table at `at`: its in-use entries and the
/// bytes from its trailer dictionary on. A cross-reference stream gives `None`.
fn xref_table(bytes: &[u8], at: usize) -> Option<(Vec<(u32, XrefEntry)>, &[u8])> {
    let mut i = skip_space(bytes, at);
    if !bytes[i..].starts_with(b"xref") {
        return None;
    }
    i += 4;
    let mut entries = Vec::new();
    loop {
        i = skip_space(bytes, i);
        if bytes[i..].starts_with(b"trailer") {
            return Some((entries, &bytes[i + 7..]));
        }
        let (start, next) = read_uint(bytes, i)?;
        let (count, next) = read_uint(bytes, skip_space(bytes, next))?;
        i = next;
        for index in 0..count {
            let (offset, next) = read_uint(bytes, skip_space(bytes, i))?;
            let (generation, next) = read_uint(bytes, skip_space(bytes, next))?;
            let kind_at = skip_space(bytes, next);
            let kind = *bytes.get(kind_at)?;
            i = kind_at + 1;
            if kind == b'n' {
                let id = u32::try_from(start.checked_add(index)?).ok()?;
                let offset = u32::try_from(offset).ok()?;
                if let Ok(generation) = u16::try_from(generation) {
                    entries.push((id, XrefEntry::Normal { offset, generation }));
                }
            } else if kind != b'f' {
                return None;
            }
        }
    }
}

/// The trailer keys this reader needs.
#[derive(Default)]
struct Trailer {
    root: Option<ObjectId>,
    prev: Option<usize>,
    hybrid: bool,
    encrypted: bool,
}

impl Trailer {
    /// Reads the trailer dictionary at the start of `bytes` (after leading
    /// white space). `None` when it is not a well-formed dictionary.
    fn read(bytes: &[u8]) -> Option<Trailer> {
        let mut t = Trailer::default();
        let mut i = skip_space(bytes, 0);
        if !bytes[i..].starts_with(b"<<") {
            return None;
        }
        i += 2;
        loop {
            i = skip_space(bytes, i);
            if bytes[i..].starts_with(b">>") {
                return Some(t);
            }
            if *bytes.get(i)? != b'/' {
                return None;
            }
            let (key, next) = read_name(bytes, i);
            let value_at = skip_space(bytes, next);
            match key {
                b"Root" => {
                    let (id, next) = read_reference(bytes, value_at)?;
                    t.root = Some(id);
                    i = next;
                }
                b"Prev" => {
                    let (value, next) = read_uint(bytes, value_at)?;
                    t.prev = Some(usize::try_from(value).ok()?);
                    i = next;
                }
                _ => {
                    if key == b"XRefStm" {
                        t.hybrid = true;
                    }
                    if key == b"Encrypt" {
                        t.encrypted = true;
                    }
                    i = skip_object(bytes, value_at, 0)?;
                }
            }
        }
    }
}

fn is_space(b: u8) -> bool {
    matches!(b, b' ' | b'\n' | b'\r' | b'\t' | b'\x0c' | b'\0')
}

fn is_delimiter(b: u8) -> bool {
    matches!(b, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

/// Skips white space and comments.
fn skip_space(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        if is_space(bytes[i]) {
            i += 1;
        } else if bytes[i] == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
        } else {
            break;
        }
    }
    i
}

fn read_uint(bytes: &[u8], i: usize) -> Option<(u64, usize)> {
    let mut end = i;
    while end < bytes.len() && bytes[end].is_ascii_digit() {
        end += 1;
    }
    if end == i || end - i > 19 {
        return None;
    }
    let value = std::str::from_utf8(&bytes[i..end]).ok()?.parse().ok()?;
    Some((value, end))
}

/// A name at `i` (which holds `/`): its bytes without the slash, and the end.
fn read_name(bytes: &[u8], i: usize) -> (&[u8], usize) {
    let mut end = i + 1;
    while end < bytes.len() && !is_space(bytes[end]) && !is_delimiter(bytes[end]) {
        end += 1;
    }
    (&bytes[i + 1..end], end)
}

/// `N G R` at `i`.
fn read_reference(bytes: &[u8], i: usize) -> Option<(ObjectId, usize)> {
    let (number, next) = read_uint(bytes, i)?;
    let (generation, next) = read_uint(bytes, skip_space(bytes, next))?;
    let r = skip_space(bytes, next);
    if bytes.get(r) != Some(&b'R') {
        return None;
    }
    Some(((u32::try_from(number).ok()?, u16::try_from(generation).ok()?), r + 1))
}

/// The end of the object at `i`: a dictionary, array, string, name, number,
/// reference or keyword.
fn skip_object(bytes: &[u8], i: usize, depth: usize) -> Option<usize> {
    if depth > 64 {
        return None;
    }
    let b = *bytes.get(i)?;
    if bytes[i..].starts_with(b"<<") {
        let mut j = i + 2;
        loop {
            j = skip_space(bytes, j);
            if bytes[j..].starts_with(b">>") {
                return Some(j + 2);
            }
            j = skip_object(bytes, j, depth + 1)?;
        }
    }
    match b {
        b'[' => {
            let mut j = i + 1;
            loop {
                j = skip_space(bytes, j);
                if *bytes.get(j)? == b']' {
                    return Some(j + 1);
                }
                j = skip_object(bytes, j, depth + 1)?;
            }
        }
        b'(' => {
            let mut j = i + 1;
            let mut open = 1usize;
            while open > 0 {
                match *bytes.get(j)? {
                    b'\\' => j += 1,
                    b'(' => open += 1,
                    b')' => open -= 1,
                    _ => {}
                }
                j += 1;
            }
            Some(j)
        }
        b'<' => {
            let end = bytes[i..].iter().position(|&c| c == b'>')?;
            Some(i + end + 1)
        }
        b'/' => Some(read_name(bytes, i).1),
        _ => {
            if let Some((_, end)) = read_reference(bytes, i) {
                return Some(end);
            }
            let mut j = i;
            while j < bytes.len() && !is_space(bytes[j]) && !is_delimiter(bytes[j]) {
                j += 1;
            }
            if j == i {
                None
            } else {
                Some(j)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;
    use lopdf::Stream;

    /// What the whole-document load gives for every page.
    fn whole(bytes: &[u8]) -> Vec<u64> {
        let doc = Document::load_mem(bytes).unwrap();
        doc.get_pages()
            .values()
            .map(|&id| {
                let page = doc.get_dictionary(id).unwrap();
                let ids: Vec<ObjectId> = match page.get(b"Contents") {
                    Ok(Object::Reference(id)) => vec![*id],
                    Ok(Object::Array(a)) => a.iter().filter_map(|o| o.as_reference().ok()).collect(),
                    _ => Vec::new(),
                };
                ids.into_iter()
                    .filter_map(|id| match doc.get_object(id) {
                        Ok(Object::Stream(s)) => Some(s.content.len() as u64),
                        _ => None,
                    })
                    .sum()
            })
            .collect()
    }

    fn lazy(bytes: &[u8], pages: usize) -> Vec<Option<u64>> {
        (0..pages).map(|p| page_content_size(bytes, p)).collect()
    }

    /// A document of `sizes.len()` pages under two levels of page tree nodes;
    /// page `n` has `sizes[n]` content streams of growing length, the second
    /// page's first stream with an indirect /Length when `indirect`.
    fn sample(sizes: &[usize], indirect: bool) -> Document {
        let mut doc = Document::with_version("1.5");
        doc.reference_table.cross_reference_type = XrefType::CrossReferenceTable;
        let pages_id = doc.new_object_id();
        let inner_id = doc.new_object_id();
        let mut outer_kids = vec![];
        let mut inner_kids = vec![];
        for (n, &streams) in sizes.iter().enumerate() {
            let mut contents = vec![];
            for s in 0..streams {
                let body = vec![b'0' + (n % 10) as u8; 40 + 17 * n + 5 * s];
                let mut stream = Stream::new(dictionary! {}, body.clone());
                stream.allows_compression = false;
                if indirect && n == 1 && s == 0 {
                    let len_id = doc.add_object(Object::Integer(body.len() as i64));
                    stream.dict.set("Length", Object::Reference(len_id));
                }
                contents.push(Object::Reference(doc.add_object(stream)));
            }
            let parent = if n % 2 == 0 { pages_id } else { inner_id };
            let mut page = dictionary! { "Type" => "Page", "Parent" => parent, "MediaBox" => vec![0.into(), 0.into(), 200.into(), 100.into()] };
            match contents.len() {
                0 => {}
                1 => page.set("Contents", contents[0].clone()),
                _ => page.set("Contents", contents),
            }
            let id = doc.add_object(page);
            if n % 2 == 0 { outer_kids.push(id.into()) } else { inner_kids.push(id.into()) }
        }
        let inner_count = inner_kids.len() as i64;
        doc.objects.insert(inner_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Parent" => pages_id, "Kids" => inner_kids, "Count" => inner_count }));
        outer_kids.insert(1.min(outer_kids.len()), inner_id.into());
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => outer_kids, "Count" => sizes.len() as i64 }));
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        doc
    }

    fn save(doc: &mut Document) -> Vec<u8> {
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn a_classic_file_gives_what_the_whole_load_gives() {
        let sizes = [1, 3, 0, 2, 1];
        let bytes = save(&mut sample(&sizes, true));
        let want = whole(&bytes);
        assert!(want.iter().any(|&n| n > 0));
        assert_eq!(lazy(&bytes, sizes.len()), want.iter().map(|&n| Some(n)).collect::<Vec<_>>());
        // Past the last page: no page.
        assert_eq!(page_content_size(&bytes, sizes.len()), None);
    }

    #[test]
    fn an_incremental_update_wins_over_the_older_object() {
        let sizes = [1, 1, 1];
        let mut doc = sample(&sizes, false);
        let first = save(&mut doc);
        // Append a newer version of the first page's content stream.
        let old = Document::load_mem(&first).unwrap();
        let page = *old.get_pages().get(&1).unwrap();
        let content = old.get_dictionary(page).unwrap().get(b"Contents").unwrap().as_reference().unwrap();
        let start = first.len();
        let body = vec![b'x'; 333];
        let mut bytes = first.clone();
        bytes.extend_from_slice(format!("\n{} {} obj\n<</Length {}>>\nstream\n", content.0, content.1, body.len()).as_bytes());
        bytes.extend_from_slice(&body);
        bytes.extend_from_slice(b"\nendstream\nendobj\n");
        let xref_at = bytes.len();
        let root = old.trailer.get(b"Root").unwrap().as_reference().unwrap();
        bytes.extend_from_slice(format!(
            "xref\n0 1\n0000000000 65535 f \n{} 1\n{:010} {:05} n \ntrailer\n<</Size {} /Root {} {} R /Prev {} /ID [(a\\)b) <00ff>]>>\nstartxref\n{}\n%%EOF\n",
            content.0, start + 1, content.1, old.max_id + 1, root.0, root.1, xref_start(&first).unwrap(), xref_at
        ).as_bytes());
        let want = whole(&bytes);
        assert_eq!(want[0], 333);
        assert_eq!(lazy(&bytes, sizes.len()), want.iter().map(|&n| Some(n)).collect::<Vec<_>>());
    }

    #[test]
    fn a_cross_reference_stream_is_left_to_the_whole_load() {
        let mut doc = sample(&[1, 1], false);
        doc.reference_table.cross_reference_type = XrefType::CrossReferenceStream;
        let bytes = save(&mut doc);
        assert!(bytes.windows(4).any(|w| w == b"XRef"), "the sample writes a cross-reference stream");
        assert_eq!(page_content_size(&bytes, 0), None);
    }

    #[test]
    fn an_encrypted_or_hybrid_trailer_is_left_to_the_whole_load() {
        let bytes = save(&mut sample(&[1], false));
        let at = bytes.windows(7).rposition(|w| w == b"trailer").unwrap() + 7;
        for key in ["/Encrypt 99 0 R ", "/XRefStm 12 "] {
            let mut changed = bytes[..at].to_vec();
            let open = bytes[at..].windows(2).position(|w| w == b"<<").unwrap() + at + 2;
            changed.extend_from_slice(&bytes[at..open]);
            changed.extend_from_slice(key.as_bytes());
            changed.extend_from_slice(&bytes[open..]);
            assert_eq!(page_content_size(&changed, 0), None, "{key}");
        }
        assert!(page_content_size(&bytes, 0).is_some());
    }

    #[test]
    fn a_broken_file_is_left_to_the_whole_load() {
        let bytes = save(&mut sample(&[1, 1], false));
        assert_eq!(page_content_size(b"not a pdf", 0), None);
        assert_eq!(page_content_size(&bytes[..bytes.len() / 2], 0), None);
        let mut bad = bytes.clone();
        let at = bad.windows(9).rposition(|w| w == b"startxref").unwrap();
        bad[at + 10] = b'9';
        bad[at + 11] = b'9';
        assert_eq!(page_content_size(&bad, 0), None);
    }
}
