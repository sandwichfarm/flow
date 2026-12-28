//! Write a self-contained FLOW 1.0 processor.
//!
//! Implement [`Processor`] and call [`export!`] once in a `cdylib` crate.
//! A host negotiates one session per instance. Control values use a bounded
//! subset of CBOR. Bulk data stays in borrowed, eight-byte-aligned mailboxes.
//!
//! ```
//! use flow_guest::{Block, Error, Offer, Processor, Result, Value, export, map};
//!
//! struct Copy;
//!
//! impl Processor for Copy {
//!     fn open(offer: Offer) -> Result<(Self, Value)> {
//!         if offer.config.is_some() {
//!             return Err(Error::Unsupported);
//!         }
//!         Ok((Self, map! {}))
//!     }
//!
//!     fn process(&mut self, block: Block<'_>) -> Result<()> {
//!         if block.input.len() != block.output.len() {
//!             return Err(Error::Invalid);
//!         }
//!         block.output.copy_from_slice(block.input);
//!         Ok(())
//!     }
//! }
//!
//! export!(Copy, profile = "demo.bytes/1", name = "Copy", role = "filter", max_bytes = 65536);
//! ```
//!
//! Build for `wasm32-unknown-unknown` with equal linker flags
//! `--initial-memory` and `--max-memory`. Reserve room for both mailboxes,
//! stack, processor state and heap. No allocator crosses the ABI.

#![deny(missing_docs)]

mod cbor;
mod descriptor;
mod guest;
mod value;

pub use cbor::{decode, encode};
pub use descriptor::Description;
pub use guest::Guest;
pub use value::Value;

/// FLOW ABI major 1, minor 0.
pub const VERSION: u32 = 1 << 16;
/// Maximum encoded metadata bytes on either side of one call.
pub const MAX_METADATA: usize = 65_536;
/// Maximum raw bytes per input or output.
pub const MAX_DATA: usize = 4_194_304;

const MAX_INTEGER: u64 = (1 << 53) - 1;

/// A guest failure. Any failure terminates the binding.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(i32)]
pub enum Error {
    /// The processor does not support this profile or configuration.
    Unsupported = -1,
    /// The host supplied a malformed or out-of-sequence call.
    Invalid = -2,
    /// The call exceeded a negotiated byte limit or mailbox capacity.
    Space = -3,
    /// The processor could not produce a valid answer.
    Failed = -4,
}

/// A processor callback or codec result.
pub type Result<T> = core::result::Result<T, Error>;

/// A validated setup offer. The SDK selects FLOW minor zero.
#[derive(Debug, PartialEq)]
pub struct Offer {
    /// The versioned profile from the guest descriptor.
    pub profile: String,
    /// Highest minor version the host supports.
    pub minor: u16,
    /// Integer ticks per second.
    pub rate: u32,
    /// Number of requests the host can have in flight.
    pub capacity: u32,
    /// Maximum bytes per payload, capped to the guest's advertised limit.
    pub max_bytes: u32,
    /// Profile setup data, with absence distinct from CBOR null.
    pub config: Option<Value>,
}

/// One half-open interval of work. Views expire when the callback returns.
pub struct Block<'a> {
    /// First tick.
    pub start: u64,
    /// Positive tick count.
    pub count: u32,
    /// Optional profile metadata.
    pub meta: Option<Value>,
    /// Immutable raw profile bytes.
    pub input: &'a [u8],
    /// Exactly the requested number of bytes, initially zero.
    pub output: &'a mut [u8],
}

/// A bounded control message.
pub struct Signal<'a> {
    /// Profile metadata.
    pub meta: Value,
    /// Optional raw payload, empty if absent.
    pub data: &'a [u8],
    /// Optional payload for a reply. Append only when returning `Some(meta)`.
    pub reply: &'a mut Vec<u8>,
}

/// Synchronous callbacks on a single processor instance.
///
/// Keep state here. The host owns delivery order, credit and deadlines.
/// Traps and failures can end the instance without a cleanup callback.
pub trait Processor: Sized {
    /// Accept an offer and return the processor and a description map.
    /// The SDK supplies missing `profile`, `name` and `role` fields and rejects
    /// conflicts with the static descriptor. Reject unsupported configuration.
    fn open(offer: Offer) -> Result<(Self, Value)>;

    /// Fill the entire result for this interval.
    fn process(&mut self, block: Block<'_>) -> Result<()>;

    /// Return zero or one reply. The default rejects unsupported controls.
    fn signal(&mut self, _signal: Signal<'_>) -> Result<Option<Value>> {
        Err(Error::Unsupported)
    }

    /// Best-effort notification before the instance is dropped.
    fn close(&mut self) {}
}
