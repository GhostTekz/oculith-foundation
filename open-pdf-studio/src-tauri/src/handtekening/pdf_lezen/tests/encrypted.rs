use super::*;

/// lopdf decrypts a document it loads, `/Contents` included. The signature
/// check needs the bytes that are in the file.
#[test]
fn an_encrypted_document_gives_its_texts_and_the_stored_signature() {
    use lopdf::encryption::crypt_filters::{Aes128CryptFilter, CryptFilter};
    use lopdf::{EncryptionState, EncryptionVersion, Permissions};
    let encrypted = |aes: bool, password: &str| {
        let mut doc = Document::load_mem(&standaard(" /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>]")).unwrap();
        let permissions = Permissions::all();
        let version = if aes {
            let filter: std::sync::Arc<dyn CryptFilter> = std::sync::Arc::new(Aes128CryptFilter);
            EncryptionVersion::V4 {
                document: &doc,
                encrypt_metadata: true,
                crypt_filters: std::collections::BTreeMap::from([(b"StdCF".to_vec(), filter)]),
                stream_filter: b"StdCF".to_vec(),
                string_filter: b"StdCF".to_vec(),
                owner_password: "owner",
                user_password: password,
                permissions,
            }
        } else {
            EncryptionVersion::V2 { document: &doc, owner_password: "owner", user_password: password, key_length: 128, permissions }
        };
        let state = EncryptionState::try_from(version).unwrap();
        doc.encrypt(&state).unwrap();
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    };
    for aes in [false, true] {
        let open = encrypted(aes, "");
        // The second time through the search for objects: the xref is not where the file says.
        let mut damaged = open.clone();
        let at = open.windows(9).rposition(|w| w == b"startxref").unwrap();
        damaged.splice(at.., *b"startxref\n7\n%%EOF");
        for pdf in [&open, &damaged] {
            let stored = load_as_stored(&open, |id, o| Some((id, o.clone()))).unwrap();
            let stored = stored.get_object((5, 0)).and_then(Object::as_dict).and_then(|d| d.get(b"Contents")).and_then(Object::as_str).unwrap();
            assert_ne!(stored, [0x30, 0x82, 0x00, 0x0A]);
            let velden = lees_handtekeningvelden(pdf).unwrap();
            assert_eq!(velden.len(), 2, "aes: {aes}");
            let w = velden[0].waarde.as_ref().unwrap();
            assert_eq!((w.naam.as_deref(), w.reden.as_deref()), (Some("Jan"), Some("Proef")), "aes: {aes}");
            assert_eq!(w.contents, stored, "aes: {aes}");
        }
        let locked = lees_handtekeningvelden(&encrypted(aes, "secret")).unwrap();
        let w = locked[0].waarde.as_ref().unwrap();
        assert_eq!((w.reden.as_deref(), w.bytebereik.as_slice()), (None, [0, 10, 20, 30].as_slice()), "aes: {aes}");
    }
}
