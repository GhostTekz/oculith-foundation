//! Read a single UTF-8 JSON line without accepting a truncated prefix.
//! Only this task owns the reader. An error terminates the session.
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt};

pub(super) async fn next(
    input: &mut (impl AsyncBufRead + Unpin),
    limit: usize,
) -> Result<Option<String>, &'static str> {
    // Allow the largest payload followed by CRLF. Limiting the read *before*
    // looking for LF also bounds a writer that never supplies a delimiter.
    let mut bytes = Vec::new();
    let read = input.take(limit as u64 + 2).read_until(b'\n', &mut bytes).await
        .map_err(|_| "Could not read the helper response.")?;
    if read == 0 {
        return Ok(None);
    }
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
        if bytes.last() == Some(&b'\r') {
            bytes.pop();
        }
    }
    if bytes.len() > limit {
        return Err("The helper response exceeded the size limit. Try a smaller selection.");
    }
    String::from_utf8(bytes).map(Some).map_err(|_| "The helper response was not valid UTF-8.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::BufReader;

    #[tokio::test]
    async fn payload_size_excludes_the_delimiter_and_preserves_the_next_reply() {
        for n in [1, 2, 32] {
            let mut input = BufReader::with_capacity(n, "é\r\n{}\n\n[]".as_bytes());
            for text in ["é", "{}", "", "[]"] {
                assert_eq!(next(&mut input, 2).await.unwrap().as_deref(), Some(text));
            }
            assert_eq!(next(&mut input, 2).await.unwrap(), None);
        }
    }

    #[tokio::test]
    async fn a_valid_prefix_is_never_dispatched_as_a_response() {
        for data in [b"{} \n".as_slice(), b"{} \r\n", b"{} ", b"{}  \n[]\n", b"\xff\n"] {
            assert!(next(&mut &data[..], 2).await.is_err());
        }
    }

    #[tokio::test]
    async fn an_unterminated_reply_stops_at_the_bound() {
        let mut input = &b"0123456789"[..];
        assert!(next(&mut input, 2).await.unwrap_err().contains("size limit"));
        assert_eq!(input, b"456789");
    }
}
