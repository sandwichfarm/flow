//! Private Wasm exports for the trusted worker. One worker owns one instance.
//! No guest pointers ever enter the host's address space.

use crate::{Error, Processor, Result, admit, mailbox::MAX_REGION};
use std::cell::RefCell;

struct Bridge {
    buffer: Box<[u8]>,
    processor: Option<Processor>,
    memory_bytes: usize,
    loaded: bool,
}

impl Bridge {
    fn new() -> Self {
        Self {
            buffer: vec![0; MAX_REGION].into_boxed_slice(),
            processor: None,
            memory_bytes: 0,
            loaded: false,
        }
    }

    fn load(&mut self, length: usize, direct: u32) -> Result<usize> {
        if std::mem::replace(&mut self.loaded, true) || direct > 1 {
            return Err(Error::State);
        }
        let artifact = admit(self.buffer.get(..length).ok_or(Error::Bounds)?)?;
        let description = artifact.descriptor().as_bytes().to_vec();
        let size = artifact.memory_bytes();
        if direct == 0 {
            self.processor = Some(artifact.instantiate()?);
        }
        self.memory_bytes = size;
        self.buffer[..description.len()].copy_from_slice(&description);
        Ok(description.len())
    }

    fn call(&mut self, op: u32, length: usize) -> Result<usize> {
        let processor = self.processor.as_mut().ok_or(Error::State)?;
        let input = self.buffer.get(..length).ok_or(Error::Bounds)?;
        let output = processor.call(op, input)?;
        self.buffer[..output.len()].copy_from_slice(output);
        Ok(output.len())
    }

    fn dispatch(&mut self, action: impl FnOnce(&mut Self) -> Result<usize>) -> i32 {
        match action(self) {
            Ok(length) => length as i32,
            Err(error) => {
                self.processor = None;
                self.memory_bytes = 0;
                self.loaded = true;
                error.code()
            }
        }
    }
}

thread_local! {
    static BRIDGE: RefCell<Bridge> = RefCell::new(Bridge::new());
}

#[unsafe(no_mangle)]
pub extern "C" fn meter_buffer() -> *mut u8 {
    BRIDGE.with_borrow_mut(|b| b.buffer.as_mut_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn meter_load(length: usize, direct: u32) -> i32 {
    BRIDGE.with_borrow_mut(|b| b.dispatch(|b| b.load(length, direct)))
}

#[unsafe(no_mangle)]
pub extern "C" fn meter_call(op: u32, length: usize) -> i32 {
    BRIDGE.with_borrow_mut(|b| b.dispatch(|b| b.call(op, length)))
}

#[unsafe(no_mangle)]
pub extern "C" fn meter_max_bytes() -> usize {
    BRIDGE.with_borrow(|b| b.processor.as_ref().map_or(0, Processor::max_bytes))
}

#[unsafe(no_mangle)]
pub extern "C" fn meter_memory_bytes() -> usize {
    BRIDGE.with_borrow(|b| b.memory_bytes)
}

#[cfg(test)]
mod tests;
