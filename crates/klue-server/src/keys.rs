//! Sub keys: keys that show a device some of the lines and nothing else. They're made in the
//! app by a device with the server's own key, and kept in `keys.json`, readable by the
//! server alone, so their owner can copy one again later.

use std::{
    io,
    path::PathBuf,
    sync::RwLock,
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64URL};
use chrono::Utc;
use klue_engine::remote::{SubKey, SubKeyRequest};

/// Who sent a request.
#[derive(Debug, Clone)]
pub enum Caller {
    /// The server's own key: everything.
    Owner,
    /// A sub key, as it was when the request came.
    Sub(SubKey),
}

impl Caller {
    /// Whether the caller may see line `id`.
    pub fn covers(&self, id: &str) -> bool {
        match self {
            Caller::Owner => true,
            Caller::Sub(key) => key.lines.covers(id),
        }
    }
}

pub struct Keys {
    path: PathBuf,
    list: RwLock<Vec<SubKey>>,
}

/// Names longer than this are cut.
const NAME_MAX: usize = 40;

impl Keys {
    pub fn open(path: PathBuf) -> Self {
        let list: Vec<SubKey> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        for key in &list {
            crate::logs::hide(&key.secret);
        }
        Self { path, list: RwLock::new(list) }
    }

    pub fn list(&self) -> Vec<SubKey> {
        self.list.read().map(|l| l.clone()).unwrap_or_default()
    }

    pub fn get(&self, id: &str) -> Option<SubKey> {
        self.list.read().ok()?.iter().find(|k| k.id == id).cloned()
    }

    /// The sub key whose secret was sent. Every key is compared in full, in constant time,
    /// so how long a refusal takes says nothing about the keys.
    pub fn find(&self, given: &str) -> Option<SubKey> {
        if given.is_empty() {
            return None;
        }
        let list = self.list.read().ok()?;
        let mut found = None;
        for key in list.iter() {
            if crate::api::same(given.as_bytes(), key.secret.as_bytes()) {
                found = Some(key.clone());
            }
        }
        found
    }

    pub fn add(&self, request: SubKeyRequest) -> io::Result<SubKey> {
        let key = SubKey {
            id: uuid::Uuid::new_v4().simple().to_string(),
            name: name(&request.name),
            secret: B64URL.encode(rand::random::<[u8; 24]>()),
            lines: request.lines,
            refresh: request.refresh,
            created_at: Utc::now(),
            generation: 1,
        };
        crate::logs::hide(&key.secret);
        self.change_list(|list| list.push(key.clone()))?;
        Ok(key)
    }

    /// Changes a key's name, lines or refreshing. `None` if there's no such key.
    pub fn change(&self, id: &str, request: SubKeyRequest) -> Option<io::Result<SubKey>> {
        let mut changed = None;
        let result = self.change_list(|list| {
            if let Some(key) = list.iter_mut().find(|k| k.id == id) {
                key.name = name(&request.name);
                key.lines = request.lines;
                key.refresh = request.refresh;
                key.generation += 1;
                changed = Some(key.clone());
            }
        });
        let key = changed?;
        Some(result.map(|_| key))
    }

    /// Revokes a key: its devices are refused from now on. `false` if there's no such key.
    pub fn remove(&self, id: &str) -> io::Result<bool> {
        let mut found = false;
        self.change_list(|list| {
            let before = list.len();
            list.retain(|k| k.id != id);
            found = list.len() != before;
        })?;
        Ok(found)
    }

    /// Forgets lines that aren't on the server any more.
    pub fn retain_lines(&self, known: impl Fn(&str) -> bool) {
        let stale = self.list.read().is_ok_and(|list| list.iter().any(|k| k.lines.0.as_ref().is_some_and(|ids| ids.iter().any(|id| !known(id)))));
        if stale {
            let _ = self.change_list(|list| list.iter_mut().for_each(|k| k.lines.retain(&known)));
        }
    }

    /// Changes the keys on disk first, and here only once they're saved.
    fn change_list(&self, f: impl FnOnce(&mut Vec<SubKey>)) -> io::Result<()> {
        let mut list = self.list.write().map_err(|_| io::Error::other("the keys' lock"))?;
        let mut changed = list.clone();
        f(&mut changed);
        let json = serde_json::to_string_pretty(&changed).map_err(io::Error::other)?;
        crate::identity::write_private(&self.path, &json)?;
        *list = changed;
        Ok(())
    }
}

fn name(text: &str) -> String {
    let name: String = text.trim().chars().take(NAME_MAX).collect();
    if name.is_empty() { "Sub key".into() } else { name }
}

#[cfg(test)]
mod tests {
    use klue_engine::remote::Lines;

    use super::*;

    #[test]
    fn sub_keys_are_kept_found_changed_and_revoked() {
        let dir = std::env::temp_dir().join(format!("klue-keys-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("keys.json");
        let keys = Keys::open(path.clone());
        let mom = keys.add(SubKeyRequest { name: "  Mom  ".into(), lines: Lines(Some(vec!["a".into(), "b".into()])), refresh: false }).unwrap();
        let all = keys.add(SubKeyRequest { name: String::new(), lines: Lines(None), refresh: true }).unwrap();
        assert_eq!((mom.name.as_str(), all.name.as_str()), ("Mom", "Sub key"));
        assert_eq!(mom.secret.len(), 32);
        assert_ne!(mom.secret, all.secret);

        assert_eq!(keys.find(&mom.secret).map(|k| k.id), Some(mom.id.clone()));
        assert!(keys.find("").is_none() && keys.find("nope").is_none());

        let changed = keys.change(&mom.id, SubKeyRequest { name: "Mom".into(), lines: Lines(Some(vec!["a".into()])), refresh: true }).unwrap().unwrap();
        assert_eq!((changed.generation, changed.refresh, changed.secret.as_str()), (2, true, mom.secret.as_str()));
        assert!(keys.change("nope", SubKeyRequest { name: "x".into(), lines: Lines(None), refresh: false }).is_none());

        keys.retain_lines(|id| id != "a");
        assert_eq!(keys.get(&mom.id).unwrap().lines, Lines(Some(vec![])));

        // Read back after a restart.
        let again = Keys::open(path.clone());
        assert_eq!(again.list(), keys.list());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }

        assert!(again.remove(&mom.id).unwrap());
        assert!(!again.remove(&mom.id).unwrap());
        assert!(again.find(&mom.secret).is_none());
        assert_eq!(Keys::open(path).list().len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }
}
