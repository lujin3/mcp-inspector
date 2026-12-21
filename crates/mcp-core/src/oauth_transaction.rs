//! Secret-free OAuth transaction metadata shared by desktop and browser adapters.
//!
//! The authorization session itself remains owned by the caller and is never
//! serialized or exposed to the UI. This type only describes the binding that
//! must be checked before consuming a one-shot callback.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OAuthTransactionBinding {
    pub config_id: String,
    pub resource: String,
    pub issuer: Option<String>,
    pub redirect_uri: String,
    pub created_at: u64,
    pub expires_at: u64,
}

impl OAuthTransactionBinding {
    pub fn new(
        config_id: impl Into<String>,
        resource: impl Into<String>,
        issuer: Option<String>,
        redirect_uri: impl Into<String>,
        ttl: Duration,
    ) -> Self {
        let created_at = now_seconds();
        let expires_at = created_at.saturating_add(ttl.as_secs());
        Self {
            config_id: config_id.into(),
            resource: resource.into(),
            issuer,
            redirect_uri: redirect_uri.into(),
            created_at,
            expires_at,
        }
    }

    pub fn is_expired_at(&self, now: u64) -> bool {
        now >= self.expires_at
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::OAuthTransactionBinding;

    #[test]
    fn oauth_binding_expires_after_ttl() {
        let binding = OAuthTransactionBinding::new(
            "config-a",
            "https://mcp.example/mcp",
            None,
            "http://127.0.0.1:6274/oauth/callback",
            Duration::from_secs(300),
        );
        assert!(!binding.is_expired_at(binding.created_at));
        assert!(binding.is_expired_at(binding.expires_at));
    }
}

fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}
