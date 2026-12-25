import { readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

// Called by the normal browser and generated-entry builds in the private
// checkout. All other resources, including QuickJS, use the normal loader.
export const plugins = [{
  name: 'flow-coverage',
  setup(build) {
    build.onLoad({ filter: /[/\\]web[/\\]src[/\\].*\.[cm]?[jt]s$/ }, async ({ path }) => {
      const file = relative(process.cwd(), path)
      if (file.startsWith('..')) throw Error('Unexpected coverage path ' + file)
      const contents = await readFile(join(process.env.FLOW_COVERAGE, 'browser', file), 'utf8')
      return { contents, loader: 'js' }
    })
  },
}]
