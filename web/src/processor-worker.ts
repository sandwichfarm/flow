import { runProcessor } from './processor-realm.ts'

// The supervisor supplies this lexical argument. The reviewed entry has no
// closure over this bootstrap, the private port or its captured operations.
declare const __flowReviewedEntry: () => void

runProcessor(self, __flowReviewedEntry)
