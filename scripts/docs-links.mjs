export const origin = 'https://flow.wubl.one'
export const repository = 'https://github.com/sandwichfarm/flow'

// The pre-merge publication lives on the protocol branch. Protected main
// builds use the merged source even after the development branch is retired.
const branch = process.env.GITHUB_REF === 'refs/heads/main' ? 'main' : 'feat/protocol'
export const checkout = repository + '/tree/' + branch
