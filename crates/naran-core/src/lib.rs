//! Naran comparison engine.
//!
//! UI independent library used by the Tauri backend:
//! - [`io`]: file reading/saving with encoding, BOM and line ending preservation
//! - [`text_diff`]: line level diff (imara-diff Histogram)
//! - [`folder`]: folder scan, pairing and classification with progress/cancel
//! - [`watch`]: change detection for open files (polling, debounced)

pub mod error;
pub mod folder;
pub mod io;
pub mod text_diff;
pub mod watch;

pub use error::{Error, Result};
