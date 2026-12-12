//! One Klue at a time. The first instance listens on a local socket (a named pipe on
//! Windows); a second launch asks it to show itself and exits. klue-cli asks it to do things
//! over the same socket (see `klue_engine::control`).

use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    sync::{Arc, Mutex, OnceLock},
};

use iced::futures::{SinkExt, Stream};
use interprocess::local_socket::{GenericNamespaced, ListenerOptions, Stream as LocalStream, ToNsName, prelude::*};
use klue_engine::{Engine, control};
use tokio::sync::mpsc;

const NAME: &str = control::SOCKET;

static REQUESTS: OnceLock<Mutex<Option<mpsc::UnboundedReceiver<Request>>>> = OnceLock::new();
/// The engine klue-cli's requests go to, and the token it must prove it has.
static CONTROL: OnceLock<(Arc<Engine>, String)> = OnceLock::new();

/// What a later launch asks the running Klue to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Request {
    Show,
    QuickView,
}

pub enum Start {
    /// This is the only Klue: carry on.
    First,
    /// Another Klue was running and has been asked to show itself.
    Second,
}

pub fn claim(quick_view: bool) -> Start {
    let Ok(name) = NAME.to_ns_name::<GenericNamespaced>() else { return Start::First };
    if let Ok(mut stream) = LocalStream::connect(name.clone()) {
        let _ = stream.write_all(if quick_view { b"quick-view\n" } else { b"show\n" });
        let _ = stream.flush();
        return Start::Second;
    }
    // Nobody answered, so a stale socket file (after a crash) can be replaced.
    let listener = match ListenerOptions::new().name(name).try_overwrite(true).create_sync() {
        Ok(l) => l,
        Err(e) => {
            tracing::warn!("single-instance socket unavailable: {e}");
            return Start::First;
        }
    };
    let (tx, rx) = mpsc::unbounded_channel();
    let _ = REQUESTS.set(Mutex::new(Some(rx)));
    std::thread::Builder::new()
        .name("klue-instance".into())
        .spawn(move || {
            for conn in listener.incoming().flatten() {
                let mut line = String::new();
                let mut conn = BufReader::new(conn);
                let _ = conn.read_line(&mut line);
                // klue-cli: answered on a thread of its own, as refreshes take a while.
                if let Some(nonce) = control::is_hello(&line).map(str::to_string) {
                    let _ = std::thread::Builder::new().name("klue-control".into()).spawn(move || answer(conn, &nonce));
                    continue;
                }
                let request = match line.trim() {
                    "quick-view" => Request::QuickView,
                    // A ping from an updated instance waiting for this one to exit.
                    "ping" => continue,
                    _ => Request::Show,
                };
                if tx.send(request).is_err() {
                    break;
                }
            }
        })
        .ok();
    Start::First
}

/// Answers klue-cli once the app is ready for it: lines, refreshes and the rest go to
/// `engine`. A new token for this run is written to `dir` for the CLI to read.
pub fn serve(engine: Arc<Engine>, dir: &Path) {
    match control::new_token(dir) {
        Ok(token) => {
            let _ = CONTROL.set((engine, token));
        }
        Err(e) => tracing::warn!("klue-cli can't ask this Klue anything: {e}"),
    }
}

/// One request from klue-cli: proof both ways, then the request and its answer.
fn answer(mut conn: BufReader<LocalStream>, nonce: &str) {
    let Some((engine, token)) = CONTROL.get() else {
        // Still starting, or without a token: the CLI sees no proof and says so.
        let _ = conn.get_mut().write_all(b"starting\n");
        return;
    };
    let own = control::nonce();
    if conn.get_mut().write_all(control::greeting(token, nonce, &own).as_bytes()).is_err() {
        return;
    }
    let mut line = String::new();
    if conn.read_line(&mut line).unwrap_or(0) == 0 {
        return;
    }
    let reply = match control::read(&line, token, &own) {
        Ok(request) => {
            tracing::info!("klue-cli asked: {}", request.name());
            crate::server::RUNTIME.block_on(control::answer(engine, request))
        }
        Err(reason) => {
            tracing::warn!("refused a request from klue-cli");
            control::Reply::Refused { reason }
        }
    };
    let mut text = serde_json::to_string(&reply).unwrap_or_default();
    text.push('\n');
    let _ = conn.get_mut().write_all(text.as_bytes());
    let _ = conn.get_mut().flush();
}

/// Waits up to `timeout` for the running Klue (the one being updated) to exit. Returns
/// whether it did.
pub fn wait_until_gone(timeout: std::time::Duration) -> bool {
    let Ok(name) = NAME.to_ns_name::<GenericNamespaced>() else { return true };
    let start = std::time::Instant::now();
    while start.elapsed() < timeout {
        match LocalStream::connect(name.clone()) {
            Ok(mut stream) => {
                let _ = stream.write_all(b"ping\n");
                drop(stream);
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            Err(_) => return true,
        }
    }
    false
}

/// Requests from later launches.
pub fn requests() -> impl Stream<Item = Request> {
    iced::stream::channel(4, async |mut output| {
        let Some(mut rx) = REQUESTS.get().and_then(|r| r.lock().ok()?.take()) else { return };
        while let Some(request) = rx.recv().await {
            if output.send(request).await.is_err() {
                break;
            }
        }
    })
}
