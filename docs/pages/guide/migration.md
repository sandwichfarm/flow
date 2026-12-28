# Migrate a project

Preserve each existing project's bytes and binding. A migration creates a new, explicitly selected implementation. The user must be able to reopen the original independently.

## Identify what is installed

Record the current artifact, publisher or local provenance, protocol, projection, digest and saved state. For a signed object verify its signature and selectors before inspecting any guest code. A greeting, filename or HTML string cannot establish the binding.

| Verified source | Launch policy |
| --- | --- |
| Signed Web manifest with no `T` or one `["T","napplet"]` | Keep the Napplet compatibility path. A FLOW-only host refuses it. |
| Signed Web manifest with one `["T","flow"]` | Admit the exact document through the iframe projection if supported. |
| Signed Wasm file event | Check the separate `flow` file selector, MIME type, immutable event ID and digest. Use Wasm admission. |
| Duplicate, malformed, conflicting or unknown selector | Stop before execution. Show the failure. |
| Local document or bundle | Require an explicit selection and a pin for those bytes. Leave earlier local records on their historical path. |

The selectors above belong to FLOW's [experimental hosting conventions](../spec/isolation.md#optional-signed-hosting-conventions). Applications can use local files alone. An installation decision for one protocol or projection carries no authority to another.

## Separate earlier Wubl devices

Earlier Wubl devices can use inbound callbacks, INC or an experimental `napplet.flow` API. A stored transport name of `flow` is insufficient evidence of this standalone protocol. Keep old device APIs, negotiated sample encodings and grants isolated.

For example, opening a project that pins a signed Napplet document still requires the original event, selector and digest. A host supporting that legacy API can translate permitted callbacks inside the isolated guest and use a private FLOW session for processing. Preserve the signed bytes and apply the original authorization checks before creating the [adapter](../api/javascript.md#adapt-a-delayed-reply). A missing required callback, unsupported encoding or failed verification must leave the device stopped. Never install a second audio transport or grant a document access to a signer, network or storage.

A new standalone HTML document registers with `window.flow.define`. Move DOM manipulation into the supported template or host. Replace device access with profile-defined input from the application. Send controls through ordered signals and write samples into the output view supplied to `process`.

A compiled artifact needs its own verified bytes, descriptor and execution policy. If the source is missing, ask for a source import before offering a source edit. A compiled alternative may share a display name with an HTML processor. Each still needs its own selection and state compatibility checks.

## Rehearse the switch

1. Preserve the signed event, digest, selected binding, project reference and original state. Keep an offline copy where the application permits it.
2. With the user's consent, fork the editable source under a distinct identity. Never overwrite an earlier publication address when changing protocols.
3. Validate the new processor under the appropriate untrusted policy. Replay a short deterministic fixture. Compare controls, automation, event timing, sample assets, saved state and output.
4. Offer an audition with both versions. Require explicit acceptance before replacing the project's selected artifact. Save the new exact pin with the project.
5. Reopen offline. Check that the selected bytes and binding survive a save and reload. Restore the earlier pin to verify rollback.

If the pin is missing or fails verification, surface the missing or rejected device. A denied artifact cannot be reclassified as a local import. A newer publication at a mutable address cannot silently replace a saved selection.
