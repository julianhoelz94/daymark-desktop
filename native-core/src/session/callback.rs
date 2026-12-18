//! Read a single bounded HTTP callback on a native authorization worker.
use std::{
    io::{self, Read},
    net::TcpStream,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

/// Some platforms inherit nonblocking mode from the listener. Only the accepted stream can wait.
/// Drain complete headers before replying, even when the browser sends them in several packets.
pub(super) fn request(stream: &mut TcpStream) -> io::Result<Zeroizing<String>> {
    stream.set_nonblocking(false)?;
    let limit = Duration::from_secs(2);
    stream.set_write_timeout(Some(limit))?;
    let started = Instant::now();
    let mut buffer = Zeroizing::new([0u8; 8192]);
    let mut used = 0;
    while used < buffer.len() {
        let remaining = limit
            .checked_sub(started.elapsed())
            .ok_or(io::ErrorKind::TimedOut)?;
        stream.set_read_timeout(Some(remaining))?;
        let n = stream.read(&mut buffer[used..])?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let start = used.saturating_sub(3);
        used += n;
        if buffer[start..used].windows(4).any(|s| s == b"\r\n\r\n") {
            let first = buffer[..used]
                .split(|b| *b == b'\r')
                .next()
                .unwrap_or_default();
            let line = std::str::from_utf8(first).map_err(|_| io::ErrorKind::InvalidData)?;
            return Ok(Zeroizing::new(line.to_owned()));
        }
    }
    Err(io::ErrorKind::InvalidData.into())
}

/// Emulate a socket inherited from a nonblocking listener on every supported OS.
#[cfg(test)]
fn receive(parts: &[&[u8]]) -> io::Result<Zeroizing<String>> {
    use std::{io::Write, net::TcpListener, thread};
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let mut sender = TcpStream::connect(listener.local_addr()?)?;
    let (mut client, _) = listener.accept()?;
    client.set_nonblocking(true)?;
    thread::scope(|scope| {
        let writer = scope.spawn(move || {
            for part in parts {
                thread::sleep(Duration::from_millis(20));
                sender.write_all(part).unwrap();
            }
        });
        let result = request(&mut client);
        writer.join().unwrap();
        result
    })
}

/// Reject truncated and oversized headers. Never parse state or codes from header values.
#[test]
fn fragmented_and_incomplete_redirects() {
    let line = receive(&[
        b"GET /?code=",
        b"test HTTP/1.1\r\nHost: localhost\r\n\r",
        b"\n",
    ])
    .unwrap();
    assert_eq!(line.as_str(), "GET /?code=test HTTP/1.1");
    assert_eq!(
        receive(&[b"GET /?code=x HTTP/1.1\r\n"]).unwrap_err().kind(),
        io::ErrorKind::UnexpectedEof
    );
    assert_eq!(
        receive(&[&[b'x'; 8192]]).unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );
    assert!(receive(&[b"GET /?code=\xff HTTP/1.1\r\n\r\n"]).is_err());
}
