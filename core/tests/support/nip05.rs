//! A NIP-05 server for the name@domain tests (#173): it answers
//! `/.well-known/nostr.json?name=<name>` from the names it was given, as a domain does.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

type Names = Arc<Mutex<HashMap<String, (String, Vec<String>)>>>;

pub struct TestNip05 {
    domain: String,
    names: Names,
    task: JoinHandle<()>,
}

impl TestNip05 {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let domain = listener.local_addr().unwrap().to_string();
        let names = Names::default();
        let task = tokio::spawn(serve(listener, names.clone()));
        Self {
            domain,
            names,
            task,
        }
    }

    /// The domain, such as `127.0.0.1:53211`, for addresses `name@domain`.
    pub fn domain(&self) -> &str {
        &self.domain
    }

    /// Publishes `name` for the key `public_key_hex`, with relays for it.
    pub fn add(&self, name: &str, public_key_hex: &str, relays: &[String]) {
        self.names.lock().unwrap().insert(
            name.to_owned(),
            (public_key_hex.to_owned(), relays.to_vec()),
        );
    }
}

impl Drop for TestNip05 {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve(listener: TcpListener, names: Names) {
    while let Ok((mut stream, _)) = listener.accept().await {
        let names = names.clone();
        tokio::spawn(async move {
            let mut request = vec![0; 4096];
            let read = stream.read(&mut request).await.unwrap_or(0);
            let request = String::from_utf8_lossy(&request[..read]).into_owned();
            let path = request.split_whitespace().nth(1).unwrap_or_default();
            let name = path
                .strip_prefix("/.well-known/nostr.json?name=")
                .unwrap_or_default();
            // Only the name asked for, as NIP-05 allows a dynamic server to answer.
            let body = match names.lock().unwrap().get(name) {
                Some((key, relays)) => serde_json::json!({
                    "names": { name: key },
                    "relays": { key: relays },
                }),
                None => serde_json::json!({ "names": {} }),
            }
            .to_string();
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes()).await;
            let _ = stream.write_all(body.as_bytes()).await;
            let _ = stream.shutdown().await;
        });
    }
}
