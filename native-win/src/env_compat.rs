//! Environment variable compatibility after the codeSkydive brand rename:
//! CODESKYDIVE_* wins, legacy OPENSKYDIVE_* is read as a fallback.

use std::env::VarError;

pub fn var(name: &str) -> Result<String, VarError> {
    match std::env::var(name) {
        Ok(v) => Ok(v),
        Err(err) => match legacy_name(name) {
            Some(old) => std::env::var(old).or(Err(err)),
            None => Err(err),
        },
    }
}

pub fn legacy_name(name: &str) -> Option<String> {
    name.strip_prefix("CODESKYDIVE_")
        .map(|suffix| format!("OPENSKYDIVE_{suffix}"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn legacy_env_name_mapping() {
        assert_eq!(
            super::legacy_name("CODESKYDIVE_NATIVE_SOCK"),
            Some("OPENSKYDIVE_NATIVE_SOCK".to_string())
        );
        assert_eq!(super::legacy_name("PATH"), None);
        assert!(super::var("CODESKYDIVE_DEFINITELY_UNSET_COMPAT_KEY").is_err());
    }
}
