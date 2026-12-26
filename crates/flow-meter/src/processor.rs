use crate::{
    Error, Result,
    admission::MAX_TABLE,
    descriptor::ABI,
    mailbox::{Regions, Request},
};
use wasmi::{Instance, Memory, Module, Store, StoreLimits, StoreLimitsBuilder, TypedFunc};

const ADMISSION_FUEL: u64 = 1_000_000;

enum Phase {
    Fresh,
    Active,
    Ended,
}

/// A single non-reentrant instance. Any failure permanently ends the session.
pub struct Processor {
    store: Store<StoreLimits>,
    memory: Memory,
    region: TypedFunc<i32, i64>,
    invoke: TypedFunc<(i32, i32), i32>,
    regions: Regions,
    phase: Phase,
}

impl Processor {
    pub(crate) fn new(module: Module, memory_bytes: usize) -> Result<Self> {
        let limits = StoreLimitsBuilder::new()
            .memory_size(memory_bytes)
            .memories(1)
            .instances(1)
            .tables(1)
            .table_elements(MAX_TABLE)
            .build();
        let mut store = Store::new(module.engine(), limits);
        store.limiter(|limits| limits);
        store.set_fuel(ADMISSION_FUEL)?;
        let instance = Instance::new(&mut store, &module, &[])?;
        let memory = instance.get_memory(&store, "memory").ok_or(Error::Bounds)?;
        let version = instance.get_typed_func::<(), i32>(&store, "flow_version")?;
        let region = instance.get_typed_func(&store, "flow_region")?;
        let invoke = instance.get_typed_func(&store, "flow_call")?;
        if version.call(&mut store, ())? != ABI {
            return Err(Error::InvalidModule("FLOW version mismatch"));
        }
        let regions = read_regions(&mut store, memory, region)?;
        let mut processor = Self {
            store,
            memory,
            region,
            invoke,
            regions,
            phase: Phase::Fresh,
        };
        processor.verify_regions()?;
        Ok(processor)
    }

    /// The largest data chunk with room for maximal metadata in either direction.
    pub fn max_bytes(&self) -> usize {
        self.regions.max_bytes()
    }

    /// Dispatch Open (1), Work (3), Signal (5) or Close (9). The returned bytes
    /// borrow the instance, so they cannot alias a subsequent guest invocation.
    /// Check the negotiated limits and semantics before using these bytes.
    pub fn call(&mut self, opcode: u32, input: &[u8]) -> Result<&[u8]> {
        let phase = std::mem::replace(&mut self.phase, Phase::Ended);
        if !matches!(
            (phase, opcode),
            (Phase::Fresh, 1) | (Phase::Active, 3 | 5 | 9)
        ) {
            return Err(Error::State);
        }
        let request = Request::parse(opcode, input)?;
        let (source, target) = (self.regions.input, self.regions.output);
        if input.len() > source.size
            || matches!(request, Request::Work { output, .. } if output > target.size)
        {
            return Err(Error::Bounds);
        }
        self.store.set_fuel(request.fuel())?;
        self.verify_regions()?;
        self.memory.data_mut(&mut self.store)[source.offset..source.offset + input.len()]
            .copy_from_slice(input);
        let status = self
            .invoke
            .call(&mut self.store, (opcode as i32, input.len() as i32))?;
        self.verify_regions()?;
        if status < 0 {
            return Err(Error::from_guest(status));
        }
        let len = status as usize;
        if len > target.size {
            return Err(Error::Bounds);
        }
        let bytes = &self.memory.data(&self.store)[target.offset..target.offset + len];
        request.check_output(bytes)?;
        if opcode != 9 {
            self.phase = Phase::Active;
        }
        Ok(bytes)
    }

    fn verify_regions(&mut self) -> Result<()> {
        if read_regions(&mut self.store, self.memory, self.region)? != self.regions {
            return Err(Error::Bounds);
        }
        Ok(())
    }
}

fn read_regions(
    store: &mut Store<StoreLimits>,
    memory: Memory,
    region: TypedFunc<i32, i64>,
) -> Result<Regions> {
    let input = region.call(&mut *store, 0)?;
    let output = region.call(&mut *store, 1)?;
    Regions::decode(input, output, memory.data(store).len())
}
