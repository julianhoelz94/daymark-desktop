//! Exercise the real HTTP encoder and body reader over isolated loopback, without a TLS exception in the app.
use super::{Net, client, transmit};
use crate::session::remote::Dav;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::Arc,
    thread,
    time::Instant,
};

/// Receive one real request, preserving any bytes read ahead in the header buffer.
fn receive(listener: &TcpListener, method: &str) -> (TcpStream, Vec<u8>) {
    let (socket, _) = listener.accept().unwrap();
    let mut buffer = BufReader::new(socket);
    let mut line = String::new();
    buffer.read_line(&mut line).unwrap();
    assert!(line.starts_with(method));
    let mut length = 0usize;
    loop {
        line.clear();
        assert_ne!(buffer.read_line(&mut line).unwrap(), 0);
        if line == "\r\n" {
            break;
        }
        if let Some(size) = line.to_lowercase().strip_prefix("content-length:") {
            length = size.trim().parse().unwrap();
        }
    }
    let mut data = vec![0; length];
    buffer.read_exact(&mut data).unwrap();
    (buffer.into_inner(), data)
}

/// Complete a disposable depth-one listing and conditional create with strong-tag readback.
fn serve(listener: TcpListener) {
    let (mut probe, xml) = receive(&listener, "PROPFIND ");
    assert!(!xml.is_empty());
    probe
        .write_all(
            b"HTTP/1.1 207 Multi-Status\r\nConnection: close\r\nContent-Length: 4\r\n\r\n<a/>",
        )
        .unwrap();
    let (mut put, data) = receive(&listener, "PUT ");
    put.write_all(b"HTTP/1.1 201 Created\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
        .unwrap();
    let (mut get, _) = receive(&listener, "GET ");
    write!(
        get,
        "HTTP/1.1 200 OK\r\nETag: \"first\"\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        data.len()
    )
    .unwrap();
    get.write_all(&data).unwrap();
}

/// Increase the synthetic payload for a standalone transport rehearsal on a roomy cloud runner.
#[test]
fn conditional_round_trip() {
    let sizes: &[usize] = if std::env::var_os("DAYMARK_DAV_MEASURE").is_some() {
        &[10, 100, 500]
    } else {
        &[1]
    };
    for size in sizes {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let worker = thread::spawn(move || serve(listener));
        let agent = client(false);
        let wire = Net {
            send: Arc::new(move |mut request| {
                *request.uri_mut() = format!("http://{addr}{}", request.uri().path())
                    .parse()
                    .unwrap();
                transmit(&agent, request)
            }),
            ..Default::default()
        };
        let dav = Dav::new(wire, "https://example.invalid/", "", "").unwrap();
        assert!(dav.list().unwrap().is_empty());
        let data = vec![42; size * 1_000_000];
        let start = Instant::now();
        assert_eq!(dav.write(None, &data).unwrap(), "\"first\"");
        println!(
            "{size} MB PUT + GET verified in {} ms",
            start.elapsed().as_millis()
        );
        worker.join().unwrap();
    }
}
