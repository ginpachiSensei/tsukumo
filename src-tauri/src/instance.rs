//! Where this copy of the app keeps its data and which ports it uses.
//!
//! Normally that's the fixed setup in CLAUDE.md. With `COMPANION_TEST_DIR` set,
//! this is a **test instance** (see harness/README.md) that can run next to the
//! real app without touching it: its own database, logs and WebView2 profile in
//! that folder, its own ports on loopback only, windows off-screen, and no
//! single-instance lock, tray, talk key, mDNS or autostart changes.
//!
//! Downloaded speech models and voices are still shared with the real app.

use std::path::PathBuf;
use std::sync::OnceLock;

pub struct Instance {
    /// Set for a test instance: everything it writes goes here
    pub test_dir: Option<PathBuf>,
    pub ws_port: u16,
    pub http_port: u16,
    pub ollama_port: u16,
    pub whisper_port: u16,
    /// Something else runs Ollama (e.g. the harness's scripted stand-in), so don't start the sidecar
    pub external_ollama: bool,
}

impl Instance {
    fn from_env(var: impl Fn(&str) -> Option<String>) -> Self {
        let test_dir = var("COMPANION_TEST_DIR").filter(|d| !d.is_empty()).map(PathBuf::from);
        // The other variables only count for a test instance, so a stray one can't move the real app
        let testing = test_dir.is_some();
        let port = |name: &str, normal: u16| {
            var(name).filter(|_| testing).and_then(|p| p.parse().ok()).unwrap_or(normal)
        };
        Self {
            ws_port: port("COMPANION_WS_PORT", 8080),
            http_port: port("COMPANION_HTTP_PORT", 8081),
            ollama_port: port("COMPANION_OLLAMA_PORT", 11434),
            whisper_port: port("COMPANION_WHISPER_PORT", 8178),
            external_ollama: testing && var("COMPANION_OLLAMA_EXTERNAL").as_deref() == Some("1"),
            test_dir,
        }
    }

    pub fn is_test(&self) -> bool {
        self.test_dir.is_some()
    }

    /// Address the WebSocket and page servers listen on
    pub fn bind_host(&self) -> &'static str {
        if self.is_test() {
            "127.0.0.1"
        } else {
            "0.0.0.0"
        }
    }
}

pub fn get() -> &'static Instance {
    static I: OnceLock<Instance> = OnceLock::new();
    I.get_or_init(|| Instance::from_env(|k| std::env::var(k).ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ports_only_move_for_a_test_instance() {
        let stray = Instance::from_env(|k| (k != "COMPANION_TEST_DIR").then(|| "1".into()));
        assert!(!stray.is_test() && !stray.external_ollama);
        assert_eq!((stray.ws_port, stray.http_port, stray.ollama_port), (8080, 8081, 11434));
        assert_eq!(stray.bind_host(), "0.0.0.0");

        let test = Instance::from_env(|k| match k {
            "COMPANION_TEST_DIR" => Some("x".into()),
            "COMPANION_WS_PORT" => Some("9000".into()),
            _ => None,
        });
        assert_eq!((test.ws_port, test.http_port), (9000, 8081));
        assert_eq!(test.bind_host(), "127.0.0.1");
    }
}
