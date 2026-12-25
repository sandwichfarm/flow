const MiB = 1024 * 1024
export const strictSourceBytes = MiB
const preparedUnits = 10 * MiB

// The fixed VM includes the smaller JS heap. Budget the original UTF-8 bytes,
// both UTF-16 strings and the maximum RGBA canvas independently. Browser engine
// overhead, transport queues and other module instances belong to the host.
const vmBytes = 32 * MiB
const canvasBytes = MiB
const stagingBytes = strictSourceBytes * 3 + preparedUnits * 2
const reservation = vmBytes + canvasBytes + stagingBytes
const budget = 16 * reservation
let committed = 0

export function reserveStrict(): (() => void) | undefined {
  if (committed + reservation > budget) return
  committed += reservation
  return () => { committed -= reservation }
}

export function checkedDocument(html: string): string {
  if (html.length > preparedUnits) throw new RangeError('Prepared iframe exceeds staging budget')
  return html
}
