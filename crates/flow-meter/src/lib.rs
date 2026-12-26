//! A bounded, import-free host for the FLOW 1.0 Wasm ABI.
//!
//! Call [admit] on locally verified bytes. Inspect [Artifact::descriptor] before
//! [Artifact::instantiate] to check application pins and profile constraints.
//! [Processor::call] accepts mailbox bytes. The host owns session identity,
//! CBOR and profile validation, deadlines and project-wide reservations.

mod admission;
#[cfg(any(test, target_arch = "wasm32"))]
mod audit;
#[cfg(any(test, target_arch = "wasm32"))]
mod bridge;
mod descriptor;
#[cfg(any(test, target_arch = "wasm32"))]
mod instrument;
mod mailbox;
mod processor;

pub use admission::{Artifact, MAX_MODULE_BYTES, admit};
pub use processor::Processor;

/// Guest status codes and fatal host refusals. Messages never include guest text.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    UnsupportedConfiguration,
    InvalidInput,
    InsufficientSpace,
    GuestFailure,
    InvalidModule(&'static str),
    Bounds,
    Trap,
    Fuel,
    State,
}

impl Error {
    /// Signed status shared with the worker bridge.
    pub fn code(self) -> i32 {
        match self {
            Self::UnsupportedConfiguration => -1,
            Self::InvalidInput => -2,
            Self::InsufficientSpace => -3,
            Self::GuestFailure => -4,
            Self::InvalidModule(_) => -5,
            Self::Bounds => -6,
            Self::Trap => -7,
            Self::Fuel => -8,
            Self::State => -9,
        }
    }

    fn from_guest(code: i32) -> Self {
        match code {
            -1 => Self::UnsupportedConfiguration,
            -2 => Self::InvalidInput,
            -3 => Self::InsufficientSpace,
            -4 => Self::GuestFailure,
            _ => Self::Trap,
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(match self {
            Self::UnsupportedConfiguration => "unsupported FLOW configuration",
            Self::InvalidInput => "guest rejected input",
            Self::InsufficientSpace => "guest ran out of space",
            Self::GuestFailure => "guest reported failure",
            Self::InvalidModule(reason) => reason,
            Self::Bounds => "FLOW bounds exceeded",
            Self::Trap => "guest trapped or returned an unknown status",
            Self::Fuel => "guest exhausted its fuel",
            Self::State => "invalid FLOW operation or state",
        })
    }
}

impl std::error::Error for Error {}

impl From<wasmparser::BinaryReaderError> for Error {
    fn from(_: wasmparser::BinaryReaderError) -> Self {
        Self::InvalidModule("malformed Wasm binary")
    }
}

impl From<wasmi::Error> for Error {
    fn from(error: wasmi::Error) -> Self {
        if error.as_trap_code() == Some(wasmi::TrapCode::OutOfFuel) {
            Self::Fuel
        } else {
            Self::Trap
        }
    }
}

type Result<T> = std::result::Result<T, Error>;
