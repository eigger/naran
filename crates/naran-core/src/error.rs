use std::path::PathBuf;

use serde::{Serialize, Serializer};

pub type Result<T> = std::result::Result<T, Error>;

/// Engine error. Serializes as its display string so it can be sent over IPC as-is.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("unknown encoding: {0}")]
    UnknownEncoding(String),
    #[error("text contains characters that cannot be represented in {0}")]
    Unmappable(String),
    #[error("operation cancelled")]
    Cancelled,
}

impl Error {
    pub(crate) fn io(path: impl Into<PathBuf>, source: std::io::Error) -> Self {
        Error::Io {
            path: path.into(),
            source,
        }
    }
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}
