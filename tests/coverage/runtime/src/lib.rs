//! Linked by the coverage wrapper only. The returned bytes are borrowed by
//! the harness until it copies the profile or calls this function again.
#![cfg(target_arch = "wasm32")]

use std::cell::RefCell;

thread_local! {
    static SNAPSHOT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn capture_profile() -> u64 {
    SNAPSHOT.with_borrow_mut(|buffer| {
        buffer.clear();
        // SAFETY: The harness takes a snapshot synchronously while no guest
        // function runs. Each instance has one thread and private memory.
        unsafe { minicov::capture_coverage(buffer).expect("LLVM profile") };
        u64::from(buffer.as_ptr() as u32) | ((buffer.len() as u64) << 32)
    })
}
