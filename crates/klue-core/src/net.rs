//! Whether this computer reaches the internet at all. When a server or a carrier doesn't
//! answer, it tells a connection that's down here apart from one that's down over there.

use std::time::Duration;

use tokio::{net::TcpStream, task::JoinSet, time::timeout};

/// Public DNS resolvers, which take connections on 443 from anywhere. A handshake is all
/// that's made: nothing is sent, and nothing about this computer goes anywhere.
const PROBES: [&str; 7] = ["1.1.1.1:443", "8.8.8.8:443", "9.9.9.9:443", "1.0.0.1:443", "8.8.4.4:443", "[2606:4700:4700::1111]:443", "[2001:4860:4860::8888]:443"];

/// How long each probe waits for an answer.
const WAIT: Duration = Duration::from_secs(4);

/// `false` when none of the probes answers. Behind a proxy, set in the environment or for the
/// carriers, which may be the only way out, there's no telling, and it says `true`.
pub async fn internet() -> bool {
    if behind_proxy() || crate::http::proxied() {
        return true;
    }
    any_answers(PROBES.map(String::from)).await
}

/// Whether any of `addresses` takes a connection within [`WAIT`].
async fn any_answers(addresses: impl IntoIterator<Item = String>) -> bool {
    let mut probes = JoinSet::new();
    for address in addresses {
        probes.spawn(async move { matches!(timeout(WAIT, TcpStream::connect(address)).await, Ok(Ok(_))) });
    }
    // The first to answer settles it; the rest are dropped with the set.
    while let Some(answered) = probes.join_next().await {
        if answered.unwrap_or(false) {
            return true;
        }
    }
    false
}

fn behind_proxy() -> bool {
    ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"].iter().any(|name| std::env::var_os(name).is_some_and(|v| !v.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn one_answer_is_enough() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let open = listener.local_addr().unwrap().to_string();
        // A port nothing listens on: taken, then let go.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().to_string();
        assert!(any_answers([closed.clone(), open]).await);
        assert!(!any_answers([closed]).await);
        assert!(!any_answers([]).await);
    }
}
