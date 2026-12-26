# Agent resources

Start with the task you need to perform. Each short file names the relevant contracts, example and checks. All resources are static. No API key or account is required.

- [Author a processor](./author.md) · <a href="/agents/author.md" target="_self" download>Markdown</a>
- [Build a host](./host.md) · <a href="/agents/host.md" target="_self" download>Markdown</a>
- [Implement another projection](../spec/projections.md) · <a href="/spec/projections.md" target="_self" download>Markdown</a>

## Find a document

| Resource | Contents |
| --- | --- |
| [llms.txt](/llms.txt) | Short index with absolute Markdown URLs |
| [llms-full.txt](/llms-full.txt) | All pages in one file with source URLs |
| [manifest.json](/manifest.json) | HTML and Markdown paths, byte counts and SHA-256 digests for individual resources |
| <a href="/SHA256SUMS" target="_self" download>SHA256SUMS</a> | Checksums for every other published file |

Paths in the manifest start at the site root. The Markdown twin of `/guide/author.html` is `/guide/author.md`. Directory indexes use `index.md`. The specification twins preserve the repository's original bytes. Fetch a trusted version of the manifest before comparing a file with its hash.

## Read the contracts

Read the [core](../spec/core.md), [isolation and threat model](../spec/isolation.md), one [projection](../spec/index.md) and the selected profile before generating code. The [JavaScript API](../api/javascript.md) and [Rust SDK](../api/rust.md) are reference implementations. The specification defines conformance.

| Machine-readable file | Use |
| --- | --- |
| [Field layout](/spec/layout.json) | Prefix offsets, sizes, operations and alignment |
| [Metadata schema](/spec/metadata.schema.json) | JSON-compatible portions of Open, Ready and Work |
| [Descriptor schema](/spec/descriptor.schema.json) | Wasm descriptor structure |
| [Session transcript](/spec/examples.json) | Matched records, mailbox calls and expected failures |
| [CBOR cases](/vectors/cbor.json) | Canonical encodings and invalid values |
| [Record cases](/vectors/wire.json) | Valid and rejected binary frames |
| [Session cases](/vectors/session.json) | Admission, cancellation, ordering and retirement |
| [Histogram cases](/examples/histogram/vectors.json) | Exact input bytes, output values and errors |

A schema can check shape after parsing. Check byte spelling, duplicate names, budgets, cross-field conditions, trusted identity and the live session independently.

## Start with real source

Read [gain HTML](/examples/gain.html.txt) or [histogram HTML](/examples/histogram/index.html.txt) as text. For a compiled example use the <a href="/examples/histogram/src/lib.rs" download>Rust source</a>, <a href="/examples/histogram/Cargo.toml" download>Cargo manifest</a> and [build instructions](../guide/compiled.md). An <a href="/examples/wat/histogram.wat" download>independent Wasm text guest</a> provides a second implementation.

Report the exact revision, projection, trust tier, host and fixtures tested. Keep unsupported functionality, unrun checks and observed failures explicit.
