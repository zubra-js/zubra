// The documentation's navigation: each group is a heading in the sidebar, and `file` is a path from the
// repository root. A page's address is its `slug`, or its path under docs/ without .md. The pages
// themselves are rendered by docs.js; demos/test/docs.test.js reads this list too. `step: false` keeps a
// Guide entry out of the guide's Previous and Next links.
export default [
  { group: 'Guide', pages: [
    { file: 'docs/guide/README.md', slug: '', label: 'Overview' },
    // Near the top while 5.x apps move; not one of the guide's steps, so outside its Previous/Next.
    { file: 'docs/migrating-to-6.0.md', label: 'Migrating to 6.0', step: false },
    { file: 'docs/guide/starter-app.md', label: 'The starter app' },
    { file: 'docs/guide/01-first-component.md', label: 'Your first component' },
    { file: 'docs/guide/02-templates.md', label: 'Templates' },
    { file: 'docs/guide/03-props-and-events.md', label: 'Two-way props and events' },
    { file: 'docs/guide/04-composition.md', label: 'Composition and slots' },
    { file: 'docs/guide/05-forms.md', label: 'Forms' },
    { file: 'docs/guide/06-async-data.md', label: 'Async data' },
    { file: 'docs/guide/07-server-rendering.md', label: 'Server rendering' },
    { file: 'docs/guide/08-read-the-output.md', label: 'Read the output' },
    { file: 'docs/guide/09-server-actions.md', label: 'Forms that post to the server' },
    { file: 'docs/guide/10-local-state.md', label: 'State on the device' },
    { file: 'docs/guide/11-motion.md', label: 'Motion' },
  ] },
  { group: 'Beyond the browser', pages: [
    { file: 'docs/actions.md', label: 'Actions (`@zubra/actions`)' },
    { file: 'docs/sync.md', label: 'Sync (`@zubra/sync`)' },
    { file: 'docs/router.md', label: 'Router (`@zubra/router`)' },
    { file: 'docs/native.md', label: 'Native (`@zubra/native`)' },
  ] },
  { group: 'Coming from a framework', pages: [
    { file: 'docs/guide/for-react-developers.md', label: 'React developers' },
    { file: 'docs/guide/for-vue-developers.md', label: 'Vue developers' },
    { file: 'docs/guide/for-svelte-developers.md', label: 'Svelte developers' },
    { file: 'docs/guide/for-angular-developers.md', label: 'Angular developers' },
  ] },
  { group: 'Topics', pages: [
    { file: 'docs/who-this-is-for.md', label: 'Who Zubra is for' },
    { file: 'docs/what-crosses-the-boundary.md', label: 'What crosses the boundary' },
    { file: 'docs/server-rendering.md', label: 'Server rendering, honestly' },
    { file: 'docs/compared-with-lit-and-stencil.md', label: 'Compared with Lit and Stencil' },
    { file: 'docs/compared-with-html-first.md', label: 'Compared with WebUI, FAST, Enhance and WebC' },
    { file: 'docs/compared-on-one-app.md', label: 'Compared on one app, twelve ways' },
    { file: 'docs/typescript.md', label: 'TypeScript in .zb files' },
    { file: 'docs/guide/other-peoples-pages.md', label: 'On other people’s pages' },
    { file: 'docs/guide/accessible-widgets.md', label: 'Accessible widgets' },
    { file: 'docs/guide/styling-libraries.md', label: 'Styling libraries' },
    { file: 'docs/editor-support.md', label: 'Editor support' },
  ] },
  { group: 'Reference', pages: [
    { file: 'docs/reference.md', label: 'Reference' },
    { file: 'docs/stability.md', label: 'Stability and tiers' },
    { file: 'docs/browser-support.md', label: 'Browser support' },
    { file: 'docs/javascript-support.md', label: 'What JavaScript runs where' },
    { file: 'docs/security.md', label: 'Security model' },
    { file: 'docs/framework-matrix.md', label: 'The framework matrix' },
    { file: 'docs/performance.md', label: 'Performance' },
    { file: 'docs/convert-measured.md', label: '`zubra convert`, measured' },
    { file: 'CHANGELOG.md', slug: 'changelog', label: 'Changelog' },
  ] },
  { group: 'Standards reports', pages: [
    { file: 'docs/standards/declarative-custom-elements.md', label: 'Declarative custom elements' },
    { file: 'docs/standards/dom-parts.md', label: 'DOM Parts' },
    { file: 'docs/standards/signals.md', label: 'Signals' },
    { file: 'docs/standards/one-source-n-consumers.md', label: 'One source, N consumers' },
  ] },
];
