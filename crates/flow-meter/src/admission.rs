use crate::{Error, Processor, Result, descriptor};
use wasmi::{
    CompilationMode, Config, CustomFuelCosts, EnforcedLimits, Engine, ExternType, Module,
    ValType::{I32, I64},
};
use wasmparser::{
    ElementItems, Encoding, FunctionBody, MemoryType, Operator, Parser, Payload, RefType, TableType,
};

/// Hard ceiling on the artifact before parsing or compilation.
pub const MAX_MODULE_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_TABLE: usize = 4096;
const MAX_FUNCTIONS: u32 = 4096;
const BAD_ABI: Error = Error::InvalidModule("missing or unexpected FLOW export");

/// A statically checked processor. No guest code has run.
pub struct Artifact<'a> {
    #[cfg(any(test, target_arch = "wasm32"))]
    binary: &'a [u8],
    descriptor: &'a str,
    memory_bytes: usize,
    module: Module,
}

impl Artifact<'_> {
    /// The exact compact UTF-8 JSON stored in the custom section.
    pub fn descriptor(&self) -> &str {
        self.descriptor
    }

    /// The fixed reservation for guest linear memory, excluding host overhead.
    pub fn memory_bytes(&self) -> usize {
        self.memory_bytes
    }

    /// Consume an admitted artifact. The original guest is never instantiated
    /// on this path. Release the interpreter's translations before rewriting.
    #[cfg(any(test, target_arch = "wasm32"))]
    pub(crate) fn program(self) -> Result<Vec<u8>> {
        drop(self.module);
        let program = crate::instrument::rewrite(self.binary)?;
        Module::validate(&engine(), &program)?;
        crate::audit::verify(self.binary, &program)?;
        Ok(program)
    }

    /// Allocate private memory, check version and establish fixed mailboxes.
    pub fn instantiate(self) -> Result<Processor> {
        Processor::new(self.module, self.memory_bytes)
    }
}

/// Check section budgets, descriptor, instruction set and exact export types.
/// The worker's pinned direct path performs this same preflight.
pub fn admit(binary: &[u8]) -> Result<Artifact<'_>> {
    if binary.len() > MAX_MODULE_BYTES {
        return Err(Error::Bounds);
    }
    let mut limits = Limits::default();
    for payload in Parser::new(0).parse_all(binary) {
        limits.check(payload?)?;
    }
    let descriptor = limits
        .descriptor
        .ok_or(Error::InvalidModule("missing flow.descriptor"))?;
    let memory_bytes = limits.memory.ok_or(BAD_ABI)?;
    let module = Module::new(&engine(), binary)
        .map_err(|_| Error::InvalidModule("invalid or unsupported Wasm module"))?;
    check_exports(&module)?;
    Ok(Artifact {
        #[cfg(any(test, target_arch = "wasm32"))]
        binary,
        descriptor,
        memory_bytes,
        module,
    })
}

fn engine() -> Engine {
    let mut config = Config::default();
    config
        .allow_start_fn(false)
        .ignore_custom_sections(true)
        .enforced_limits(EnforcedLimits::strict())
        .compilation_mode(CompilationMode::Eager)
        .wasm_multi_memory(false)
        .wasm_tail_call(false)
        .wasm_extended_const(false)
        .wasm_reference_types(true)
        .set_max_recursion_depth(512)
        .set_max_stack_height(1024 * 1024)
        .set_max_cached_stacks(1)
        .consume_fuel(true)
        .fuel_cost(CustomFuelCosts {
            bytes_copied_per_fuel: 4,
            fuel_per_bytes_translated: 7,
            fuel_per_bytes_validated: 2,
        });
    Engine::new(&config)
}

fn check_exports(module: &Module) -> Result<()> {
    let mut required = 0;
    for export in module.exports() {
        match (export.name(), export.ty()) {
            ("memory", ExternType::Memory(_)) => {}
            ("flow_version", ExternType::Func(f))
                if f.params().is_empty() && f.results() == [I32] => {}
            ("flow_region", ExternType::Func(f)) if f.params() == [I32] && f.results() == [I64] => {
            }
            ("flow_call", ExternType::Func(f))
                if f.params() == [I32, I32] && f.results() == [I32] => {}
            // Rust's linker emits these two immutable markers.
            ("__data_end" | "__heap_base", ExternType::Global(g))
                if g.mutability().is_const() && g.content() == I32 =>
            {
                continue;
            }
            _ => return Err(BAD_ABI),
        }
        required += 1;
    }
    if required != 4 {
        return Err(BAD_ABI);
    }
    Ok(())
}

#[derive(Default)]
struct Limits<'a> {
    descriptor: Option<&'a str>,
    memory: Option<usize>,
    custom_sections: usize,
    locals: u32,
}

impl<'a> Limits<'a> {
    fn check(&mut self, payload: Payload<'a>) -> Result<()> {
        match payload {
            Payload::Version {
                encoding: Encoding::Module,
                num: 1,
                ..
            }
            | Payload::End(_) => {}
            Payload::TypeSection(types)
                if types.count() <= 1024 && types.range().len() <= 65536 =>
            {
                for ty in types.into_iter_err_on_gc_types() {
                    let ty = ty?;
                    if ty.params().len() > 32 || ty.results().len() > 32 {
                        return Err(Error::Bounds);
                    }
                }
            }
            Payload::FunctionSection(f) if f.count() <= MAX_FUNCTIONS => {}
            Payload::TableSection(tables) if tables.count() <= 1 => {
                for table in tables {
                    check_table(table?.ty)?;
                }
            }
            Payload::MemorySection(memories) if memories.count() == 1 => {
                for memory in memories {
                    self.memory = Some(memory_size(memory?)?);
                }
            }
            Payload::GlobalSection(g) if g.count() <= 256 => {}
            Payload::ExportSection(e) if e.count() <= 6 => {}
            Payload::ElementSection(elements) if elements.count() <= 64 => {
                let mut total = 0;
                for element in elements {
                    let ElementItems::Functions(indices) = element?.items else {
                        return Err(Error::InvalidModule("unsupported table initializer"));
                    };
                    total += indices.count() as usize;
                    if total > MAX_TABLE {
                        return Err(Error::Bounds);
                    }
                }
            }
            Payload::DataSection(d) if d.count() <= 512 => {}
            Payload::DataCountSection { count, .. } if count <= 512 => {}
            Payload::CodeSectionStart { count, size, .. }
                if count <= MAX_FUNCTIONS && size <= 1024 * 1024 => {}
            Payload::CodeSectionEntry(body) => self.function(body)?,
            Payload::CustomSection(section) if self.custom_sections < 128 => {
                self.custom_sections += 1;
                if section.name() == "flow.descriptor" {
                    if self.descriptor.is_some() {
                        return Err(Error::InvalidModule("duplicate flow.descriptor"));
                    }
                    self.descriptor = Some(descriptor::parse(section.data())?);
                }
            }
            _ => {
                return Err(Error::InvalidModule(
                    "unsupported or oversized Wasm section",
                ));
            }
        }
        Ok(())
    }

    fn function(&mut self, body: FunctionBody<'_>) -> Result<()> {
        if body.range().len() > 128 * 1024 {
            return Err(Error::Bounds);
        }
        let mut locals = 0u32;
        for group in body.get_locals_reader()? {
            locals = locals.saturating_add(group?.0);
            if locals > 4096 {
                return Err(Error::Bounds);
            }
        }
        self.locals += locals;
        if self.locals > 65536 {
            return Err(Error::Bounds);
        }
        let mut depth = 1u32;
        for op in body.get_operators_reader()? {
            match op? {
                Operator::Block { .. } | Operator::Loop { .. } | Operator::If { .. } => {
                    depth += 1;
                    if depth > 129 {
                        return Err(Error::Bounds);
                    }
                }
                Operator::End => depth = depth.checked_sub(1).ok_or(BAD_ABI)?,
                Operator::BrTable { targets } if targets.len() > 4096 => return Err(Error::Bounds),
                _ => {}
            }
        }
        Ok(())
    }
}

fn memory_size(ty: MemoryType) -> Result<usize> {
    if ty.shared
        || ty.memory64
        || ty.page_size_log2.is_some()
        || !(1..=512).contains(&ty.initial)
        || ty.maximum != Some(ty.initial)
    {
        return Err(Error::InvalidModule("expected fixed private wasm32 memory"));
    }
    Ok(ty.initial as usize * 65536)
}

fn check_table(ty: TableType) -> Result<()> {
    if ty.shared
        || ty.table64
        || ty.element_type != RefType::FUNCREF
        || ty.initial > MAX_TABLE as u64
        || ty.maximum != Some(ty.initial)
    {
        return Err(Error::InvalidModule(
            "expected bounded private function table",
        ));
    }
    Ok(())
}
