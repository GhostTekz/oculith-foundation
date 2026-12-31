//! lopdf's object reader over the bytes as they are in the file.
//!
//! lopdf decrypts a document it loads whole, `/Contents` of a signature
//! included, which the standard leaves unencrypted. Readers that need the
//! stored bytes start here.

use std::borrow::Cow;
use std::collections::BTreeMap;

use lopdf::{Document, Reader};

const ENCRYPT: &[u8] = b"/Encrypt";
/// `/Encrypt` spelled so that lopdf does not know it, and as long.
const HIDDEN: &[u8] = b"/Encryp_";

pub(crate) fn reader(buffer: &[u8], document: Document) -> Reader<'_> {
    Reader { buffer, document, encryption_state: None, raw_objects: BTreeMap::new(), password: None, strict: false }
}

/// The whole document, dictionaries only through `filter`, nothing decrypted.
pub(crate) fn load_as_stored(
    bytes: &[u8],
    filter: fn(lopdf::ObjectId, &mut lopdf::Object) -> Option<(lopdf::ObjectId, lopdf::Object)>,
) -> Option<Document> {
    let hidden = hide_encryption(bytes);
    let mut document = reader(&hidden, Document::new()).read(Some(filter)).ok()?;
    // A name written another way (`/Encr#79pt`) is not hidden, and is decrypted.
    if document.encryption_state.is_some() || document.trailer.has(&ENCRYPT[1..]) {
        return None;
    }
    if let Some(encryption) = document.trailer.remove(&HIDDEN[1..]) {
        document.trailer.set(&ENCRYPT[1..], encryption);
    }
    Some(document)
}

/// Same length, so every position in the file stays what it was.
fn hide_encryption(bytes: &[u8]) -> Cow<'_, [u8]> {
    let mut out = Cow::Borrowed(bytes);
    for at in memchr::memmem::find_iter(bytes, ENCRYPT) {
        let end = at + ENCRYPT.len();
        // Not /EncryptMetadata, which is a name of its own.
        if !bytes.get(end).is_some_and(u8::is_ascii_alphanumeric) {
            out.to_mut()[at..end].copy_from_slice(HIDDEN);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_whole_name_is_hidden_and_nothing_moves() {
        let bytes = b"<< /Encrypt 9 0 R /EncryptMetadata true /Encrypt<<>> >>";
        let hidden = hide_encryption(bytes);
        assert_eq!(&*hidden, b"<< /Encryp_ 9 0 R /EncryptMetadata true /Encryp_<<>> >>".as_slice());
        assert!(matches!(hide_encryption(b"<< /Size 3 >>"), Cow::Borrowed(_)));
    }
}
