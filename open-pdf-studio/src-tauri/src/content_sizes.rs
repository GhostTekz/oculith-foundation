//! The compressed content-stream bytes of one page, read without loading the
//! whole document: the page's own streams plus the form XObjects they draw
//! (`drawn_form_bytes`), so a sheet placed in a form weighs what it draws.
//!
//! `lopdf::Document::load` parses every object of the file and copies every
//! stream into memory: on a set of a gigabyte of scanned sheets that is
//! seconds and several gigabytes, for one number per page. Here only the
//! cross-reference tables, the trailer, the page tree nodes on the way to the
//! page, the page's own content streams and the forms they draw are read,
//! through lopdf's own object parser over the file bytes (a memory map pages
//! in only what is touched). The sum is the one a whole-document load gives: the streams are
//! parsed by the same parser.
//!
//! Only files with classic cross-reference tables are read this way (any
//! number of incremental updates). A cross-reference stream, a hybrid file,
//! an encrypted file, a stream whose length cannot be read, or any object
//! that does not parse gives `None`. Only smaller documents fall back to a
//! whole-file probe. Large documents stay on the page reader.

use std::borrow::Cow;
use std::collections::HashSet;

use lopdf::xref::{Xref, XrefEntry, XrefType};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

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
    let reader = crate::pdf_reader::reader(bytes, document);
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
    let mut streams = Vec::new();
    for id in ids {
        match get(id)? {
            // A stream whose /Length could not be read here has no content
            // yet: a whole-document load finds its end another way.
            Object::Stream(s) if s.start_position.is_some() => return None,
            Object::Stream(s) => streams.push(s),
            _ => {}
        }
    }
    let own: u64 = streams.iter().map(|s| s.content.len() as u64).sum();
    let get_form = |id| get(id).map(Cow::Owned);
    let refs: Vec<&Stream> = streams.iter().collect();
    Some(own + drawn_form_bytes(&get_form, page, &refs)?)
}

/// Page contents at most this long (compressed) are read for the forms they
/// draw. A sheet whose drawing sits in forms (a page placed on another, a
/// stamped or imposed sheet) has a few bytes of its own: `/Fx0 Do`. A page
/// with more content of its own is weighed by its own streams.
const FORM_SCAN_BYTES: usize = 64 * 1024;
/// Forms followed for one page at most, and their nesting.
const MAX_FORMS: usize = 4096;
const FORM_DEPTH_LIMIT: usize = 12;

/// The compressed bytes of the form XObjects a page's content streams draw
/// (`/Name Do` with `Name` a form in the page's resources), and of the forms
/// those draw in turn. Each form counts once, however often it is drawn. A
/// form that is only listed in the resources does not count: some files
/// share one resource dictionary between all their pages. Used by both the
/// reader above and the whole-document load (`page_content_sizes`), so the
/// two give the same number; `None` when a drawn form's /Length could not be
/// read (the reader above then leaves the page to the whole load).
pub(crate) fn drawn_form_bytes<'a>(get: &dyn Fn(ObjectId) -> Option<Cow<'a, Object>>, page: &Dictionary, contents: &[&Stream]) -> Option<u64> {
    if contents.iter().map(|s| s.content.len()).sum::<usize>() > FORM_SCAN_BYTES {
        return Some(0);
    }
    let Some(resources) = page_resources(get, page) else { return Some(0) };
    let mut seen = HashSet::new();
    let mut total = 0u64;
    for s in contents {
        if let Some(content) = decoded(s) {
            total += forms_drawn(get, &content, &resources, &mut seen, 0)?;
        }
    }
    Some(total)
}

fn forms_drawn<'a>(get: &dyn Fn(ObjectId) -> Option<Cow<'a, Object>>, content: &[u8], resources: &Dictionary, seen: &mut HashSet<ObjectId>, depth: usize) -> Option<u64> {
    if depth >= FORM_DEPTH_LIMIT {
        return Some(0);
    }
    let Some(xobjects) = resources.get(b"XObject").ok().and_then(|o| resolved(get, o)) else { return Some(0) };
    let Ok(xobjects) = xobjects.as_dict() else { return Some(0) };
    let mut total = 0u64;
    for name in drawn_names(content) {
        if seen.len() >= MAX_FORMS {
            break;
        }
        let Ok(id) = xobjects.get(&name).and_then(Object::as_reference) else { continue };
        if !seen.insert(id) {
            continue;
        }
        let Some(object) = get(id) else { continue };
        let Object::Stream(form) = object.as_ref() else { continue };
        if form.start_position.is_some() {
            return None;
        }
        if form.dict.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Form".as_slice()) {
            continue;
        }
        total += form.content.len() as u64;
        if form.content.len() > FORM_SCAN_BYTES {
            continue;
        }
        // A form without resources of its own uses those it is drawn with.
        let own = form.dict.get(b"Resources").ok().and_then(|o| resolved(get, o)).and_then(|o| o.as_dict().ok().cloned());
        if let Some(inner) = decoded(form) {
            total += forms_drawn(get, &inner, own.as_ref().unwrap_or(resources), seen, depth + 1)?;
        }
    }
    Some(total)
}

/// The page's resources, inherited from a page tree node when it has none.
fn page_resources<'a>(get: &dyn Fn(ObjectId) -> Option<Cow<'a, Object>>, page: &Dictionary) -> Option<Dictionary> {
    let mut node = page.clone();
    for _ in 0..PAGE_TREE_DEPTH_LIMIT {
        if let Ok(r) = node.get(b"Resources") {
            return resolved(get, r)?.as_dict().ok().cloned();
        }
        node = get(node.get(b"Parent").ok()?.as_reference().ok()?)?.as_dict().ok()?.clone();
    }
    None
}

fn resolved<'a>(get: &dyn Fn(ObjectId) -> Option<Cow<'a, Object>>, o: &Object) -> Option<Object> {
    match o {
        Object::Reference(id) => get(*id).map(Cow::into_owned),
        other => Some(other.clone()),
    }
}

/// A content stream's operators: unfiltered as stored, or decoded.
fn decoded(s: &Stream) -> Option<Vec<u8>> {
    match s.filters() {
        Ok(filters) if !filters.is_empty() => s.decompressed_content().ok(),
        _ => Some(s.content.clone()),
    }
}

/// The end of the literal string that opens at `i`: parentheses nest, a
/// backslash escapes the next byte.
fn past_string(bytes: &[u8], mut i: usize) -> usize {
    let mut depth = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1,
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    i
}

/// The names a content stream paints with `Do`, in order. Text in a string
/// or a comment is not an operator.
fn drawn_names(content: &[u8]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < content.len() {
        match content[i] {
            b'(' => {
                i = past_string(content, i);
                continue;
            }
            b'%' => {
                i = skip_space(content, i);
                continue;
            }
            b'/' => {}
            _ => {
                i += 1;
                continue;
            }
        }
        let (name, end) = read_name(content, i);
        let k = skip_space(content, end);
        if content[k..].starts_with(b"Do") && content.get(k + 2).map_or(true, |&b| is_space(b) || is_delimiter(b)) {
            out.push(name.to_vec());
        }
        i = end.max(i + 1);
    }
    out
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
        match dict.get_type() {
            Ok(b"Page") => {
                if seen == n {
                    return Some(kid_id);
                }
                seen += 1;
            }
            Ok(b"Pages") => {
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
                let streams: Vec<&Stream> = ids.into_iter()
                    .filter_map(|id| match doc.get_object(id) {
                        Ok(Object::Stream(s)) => Some(s),
                        _ => None,
                    })
                    .collect();
                // As page_content_sizes in lib.rs.
                let get = |id| doc.get_object(id).ok().map(Cow::Borrowed);
                streams.iter().map(|s| s.content.len() as u64).sum::<u64>() + drawn_form_bytes(&get, page, &streams).unwrap()
            })
            .collect()
    }

    fn raw_stream(dict: lopdf::Dictionary, body: Vec<u8>) -> Stream {
        let mut s = Stream::new(dict, body);
        s.allows_compression = false;
        s
    }

    fn form(doc: &mut Document, body: &[u8], resources: Option<lopdf::Dictionary>) -> ObjectId {
        let mut dict = dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 10.into(), 10.into()] };
        if let Some(r) = resources {
            dict.set("Resources", r);
        }
        doc.add_object(raw_stream(dict, body.to_vec()))
    }

    /// One page drawing `content`, with `resources` on the page or, when
    /// `inherited`, on its page tree node.
    fn form_page(doc: &mut Document, content: &[u8], resources: lopdf::Dictionary, inherited: bool) -> Vec<u8> {
        doc.reference_table.cross_reference_type = XrefType::CrossReferenceTable;
        let pages_id = doc.new_object_id();
        let contents = doc.add_object(raw_stream(dictionary! {}, content.to_vec()));
        let mut page = dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => contents, "MediaBox" => vec![0.into(), 0.into(), 200.into(), 100.into()] };
        let mut pages = dictionary! { "Type" => "Pages", "Count" => 1 };
        if inherited { pages.set("Resources", resources) } else { page.set("Resources", resources) }
        let page_id = doc.add_object(page);
        pages.set("Kids", vec![page_id.into()]);
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        save(doc)
    }

    #[test]
    fn a_page_weighs_the_forms_it_draws_once_each() {
        let mut doc = Document::with_version("1.5");
        let inner = form(&mut doc, &[b'i'; 300], None);
        let outer = form(&mut doc, b"q /In Do Q q /In Do Q", Some(dictionary! { "XObject" => dictionary! { "In" => inner } }));
        let listed = form(&mut doc, &[b'u'; 5000], None);
        let image = doc.add_object(raw_stream(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 1, "Height" => 1 }, vec![0; 777]));
        let content = b"q 1 0 0 1 0 0 cm /Fx0 Do Q /Fx0 Do\n/Im0 Do /Missing Do (a /Fx9 Do in a string is not an operator)";
        let resources = dictionary! { "XObject" => dictionary! { "Fx0" => outer, "Fx9" => listed, "Im0" => image } };
        let bytes = form_page(&mut doc, content, resources, false);
        // The page's own bytes, the outer form and the inner form drawn
        // twice; not the form only listed, not the image.
        let want = content.len() as u64 + 21 + 300;
        assert_eq!(whole(&bytes), vec![want]);
        assert_eq!(page_content_size(&bytes, 0), Some(want));
    }

    #[test]
    fn inherited_resources_compressed_streams_and_a_form_that_draws_itself() {
        let mut doc = Document::with_version("1.5");
        let looped = doc.new_object_id();
        let mut body = Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form",
            "Resources" => dictionary! { "XObject" => dictionary! { "Self" => looped } } }, b"q /Self Do Q 0 0 m 10 10 l S".repeat(40));
        body.compress().unwrap();
        let looped_len = body.content.len() as u64;
        doc.objects.insert(looped, Object::Stream(body));
        let mut contents = Stream::new(dictionary! {}, b"/Fx Do".to_vec());
        contents.compress().unwrap();
        let resources = dictionary! { "XObject" => dictionary! { "Fx" => looped } };
        doc.reference_table.cross_reference_type = XrefType::CrossReferenceTable;
        let pages_id = doc.new_object_id();
        let contents_len = contents.content.len() as u64;
        let contents = doc.add_object(contents);
        let page_id = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => contents });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![page_id.into()], "Resources" => resources }));
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        let bytes = save(&mut doc);
        assert_eq!(whole(&bytes), vec![contents_len + looped_len]);
        assert_eq!(page_content_size(&bytes, 0), Some(contents_len + looped_len));
    }

    #[test]
    fn a_page_with_its_own_drawing_is_not_read_for_forms() {
        let mut doc = Document::with_version("1.5");
        let fx = form(&mut doc, &[b'f'; 1000], None);
        let mut content = b"/Fx Do ".to_vec();
        content.resize(FORM_SCAN_BYTES + 1, b' ');
        let bytes = form_page(&mut doc, &content, dictionary! { "XObject" => dictionary! { "Fx" => fx } }, true);
        assert_eq!(page_content_size(&bytes, 0), Some(content.len() as u64));
        assert_eq!(whole(&bytes), vec![content.len() as u64]);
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
