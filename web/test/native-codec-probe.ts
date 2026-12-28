import { mock } from 'node:test'
import * as codec from '../src/cbor.ts'

// Keep the real codec, including any instrumentation from the coverage loader.
// The observer is imported only by the isolated codec-count test.
export const MAX_METADATA_BYTES = codec.MAX_METADATA_BYTES
export const encodeValue = mock.fn(codec.encodeValue)
export const decodeValue = mock.fn(codec.decodeValue)
