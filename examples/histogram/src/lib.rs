//! Count the occurrences of each possible byte in one FLOW block.
//! Each tick represents one unsigned eight-bit sample or image pixel.

use flow_guest::{Block, Error, Offer, Processor, Result, Signal, Value, export, map};

/// Stateless processor with 256 counters per result.
pub struct Histogram;

impl Processor for Histogram {
    fn open(offer: Offer) -> Result<(Self, Value)> {
        if offer.config.is_some() || offer.max_bytes < 1024 {
            return Err(Error::Unsupported);
        }
        Ok((Self, map! {}))
    }

    fn process(&mut self, block: Block<'_>) -> Result<()> {
        if block.meta.is_some()
            || block.count as usize != block.input.len()
            || block.output.len() != 1024
        {
            return Err(Error::Invalid);
        }
        let mut bins = [0u32; 256];
        for &byte in block.input {
            bins[usize::from(byte)] += 1;
        }
        for (out, count) in block.output.as_chunks_mut::<4>().0.iter_mut().zip(bins) {
            *out = count.to_le_bytes();
        }
        Ok(())
    }

    fn signal(&mut self, signal: Signal<'_>) -> Result<Option<Value>> {
        if !signal.data.is_empty() || signal.meta.as_str() != Some("ping") {
            return Err(Error::Unsupported);
        }
        Ok(Some(signal.meta))
    }
}

export!(
    Histogram,
    profile = "flow.histogram/1",
    name = "Histogram",
    role = "analysis",
    max_bytes = 65536,
);
