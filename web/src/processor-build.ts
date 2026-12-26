import { processorWorker } from '../generated/processor-worker.ts'

/** Identify the exact, separately verified entry in a build or coverage trace.
 * The reviewed entry is an argument, outside the private bootstrap's closure.
 * The offset is measured in UTF-16 code units, as in script coverage ranges. */
export function processorProgram(source: string): { code: string, offset: number } {
  const prefix = '((__flowReviewedEntry) => {\n' + processorWorker + '\n})(function () { "use strict";\n'
  return { code: prefix + source + '\n});', offset: prefix.length }
}
