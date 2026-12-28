import { defineConfig } from 'vitepress'
import { checkout, origin } from '../../scripts/docs-links.mjs'

function section(text, links) {
  return { text, items: links.map(([text, link]) => ({ text, link })) }
}

export default defineConfig({
  lang: 'en',
  title: 'FLOW',
  description: 'A local processing protocol for HTML and WebAssembly. Write a processor, build a host or implement a projection.',
  srcDir: 'target/pages',
  outDir: 'dist',
  // VitePress assigns local search IDs in the order that reads complete.
  // Stable IDs keep all page and asset hashes reproducible for a given input.
  buildConcurrency: 1,
  srcExclude: ['public/**'],
  appearance: true,
  markdown: {
    theme: { light: 'github-light-high-contrast', dark: 'github-dark-high-contrast' },
  },
  vite: {
    plugins: [{
      name: 'flow-lab-index',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.url?.split('?')[0] === '/lab/') {
            request.url = request.url.replace('/lab/', '/lab/index.html')
          }
          next()
        })
      },
    }],
  },
  head: [
    ['link', { rel: 'icon', href: '/mark.svg', type: 'image/svg+xml' }],
    ['link', { rel: 'stylesheet', href: '/fonts.css' }],
    ['meta', { name: 'theme-color', content: '#102731' }],
  ],
  transformHead({ pageData }) {
    const path = pageData.relativePath.replace(/index\.md$/, '').replace(/\.md$/, '.html')
    return [['link', { rel: 'canonical', href: origin + '/' + path }]]
  },
  themeConfig: {
    logo: { src: '/mark.svg', alt: '' },
    search: {
      provider: 'local',
      options: {
        // Separate the visible label from VitePress's adjacent shortcut key.
        translations: {
          button: { buttonText: 'Search ', buttonAriaLabel: 'Search. K with Control or Command' },
        },
      },
    },
    outline: { level: [2, 3], label: 'On this page' },
    nav: [
      { text: 'Guides', link: '/guide/', activeMatch: '^/guide/' },
      { text: 'Specification', link: '/spec/', activeMatch: '^/spec/' },
      { text: 'API', link: '/api/javascript', activeMatch: '^/api/' },
      { text: 'Agents', link: '/agents/', activeMatch: '^/agents/' },
      { text: 'Lab ↗', link: '/lab/', target: '_self', rel: 'external' },
      { text: 'GitHub', link: checkout },
    ],
    sidebar: [
      section('Start here', [
        ['Introduction', '/guide/'],
        ['Design principles', '/guide/philosophy'],
        ['Follow one block', '/guide/lifecycle'],
      ]),
      section('Write a processor', [
        ['One HTML file', '/guide/author'],
        ['Build a Rust guest', '/guide/compiled'],
        ['Compare both guests', '/guide/histogram'],
      ]),
      section('Build an application', [
        ['A minimal browser host', '/guide/host'],
        ['Wubl audio and routing', '/guide/wubl'],
        ['Migrate a project', '/guide/migration'],
        ['Measure performance', '/guide/performance'],
        ['Results', '/guide/results'],
      ]),
      section('FLOW 1.0 specification', [
        ['Scope and status', '/spec/'],
        ['Core', '/spec/core'],
        ['Isolation and threats', '/spec/isolation'],
        ['Records and metadata', '/spec/wire'],
        ['Iframe and window.flow', '/spec/iframe'],
        ['WebAssembly ABI', '/spec/wasm'],
        ['Host requirements', '/spec/host'],
        ['Conformance', '/spec/conformance'],
        ['Add a projection', '/spec/projections'],
      ]),
      section('Reference', [
        ['JavaScript API', '/api/javascript'],
        ['Rust SDK', '/api/rust'],
        ['Agent resources', '/agents/'],
        ['Author checklist', '/agents/author'],
        ['Host checklist', '/agents/host'],
        ['Build and deploy', '/guide/deploy'],
      ]),
    ],
    footer: { message: 'FLOW 1.0 · Experimental protocol · MIT license' },
  },
})
