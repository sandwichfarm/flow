//! Exercise the real Wasm exports from a callback inside the linked module.
//! Only the wasm32 target exports these entry points.
#![cfg(target_arch = "wasm32")]

use flow_guest::{Block, Error, Offer, Processor, Result, Value, encode, export, map};

struct Nested;

export!(
    Nested,
    profile = "test.nested/1",
    name = "Nested",
    role = "filter",
    max_bytes = 16,
);

// These symbols are defined by the macro above, in the same Wasm module.
unsafe extern "C" {
    fn flow_region(kind: u32) -> u64;
    fn flow_call(opcode: u32, length: u32) -> i32;
}

impl Processor for Nested {
    fn open(_: Offer) -> Result<(Self, Value)> {
        // SAFETY: both entry points take integers and validate their arguments.
        unsafe {
            assert_eq!(flow_region(0), 0);
            assert_eq!(flow_call(9, 0), Error::Failed as i32);
        }
        Ok((Self, map! {}))
    }

    fn process(&mut self, _: Block<'_>) -> Result<()> {
        Ok(())
    }
}

#[test]
fn nested_entries_cannot_borrow_the_active_mailboxes() {
    let offer = encode(&map! {
        "profile" => "test.nested/1", "rate" => 1, "minor" => 0, "capacity" => 1, "maxBytes" => 16,
    })
    .unwrap();
    // SAFETY: the previous call ended, and we check the size of the reserved
    // input region before copying from a separately allocated private Vec.
    unsafe {
        let span = flow_region(0);
        assert!(offer.len() <= (span >> 32) as usize);
        let ptr = span as u32 as *mut u8;
        assert!(!ptr.is_null());
        std::ptr::copy_nonoverlapping(offer.as_ptr(), ptr, offer.len());
        assert!(flow_call(1, offer.len() as u32) > 0);
        assert_eq!(flow_region(0), span);
        assert_eq!(flow_call(9, 0), 0);
    }
}
