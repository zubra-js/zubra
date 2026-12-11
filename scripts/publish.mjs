// Publishes the ten npm packages for the current version, in the order they depend on each other:
//
//   node scripts/publish.mjs [--dry-run]
//
// Run it from the repository on `main`, after the release PR is merged (scripts/bump-version.sh
// set the version, and the changelog has its entry). A package whose version is already on npm is
// skipped, so it can be run again after a failure. --dry-run does everything but publish.
//
// In GitHub Actions (.github/workflows/release.yml, on every push to main), it runs the same way and
// publishes with provenance: npm then shows each version's source commit and the workflow that built
// it, linked to the repository. There, npm authenticates as a trusted publisher (no token).
//
// npm may open the browser to authenticate; the compiler is built first (it needs the WebAssembly
// toolchain, and refuses to be packed without zubra.wasm). Afterwards the VS Code extension is
// packaged with `npm run package` in editors/vscode, which installs the language server from npm.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const dry = process.argv.includes('--dry-run');
const actions = process.env.GITHUB_ACTIONS === 'true';
// A shell, because npm is a .cmd file on Windows, which Node won't start directly. The arguments are fixed strings.
const npm = (args, cwd, stdio = 'inherit') => spawnSync('npm', args, { cwd, stdio, shell: true, encoding: 'utf8' });

// The order matters: the plugin and the server need the runtime and the compiler, and create-zubra's
// templates need all of them. The compiler is built first. @zubra/sync needs the runtime, and
// @zubra/actions the compiler and the server, and @zubra/router the same two.
//
// A package's first version can't come from here in CI: npm sets up trusted publishing only for a
// package that exists. Publish it once by hand (`npm publish --access public` in its directory, on
// main), set up trusted publishing for it, and run the release workflow again.
const packages = [
  { dir: 'runtime' },
  { dir: 'compiler', build: true },
  { dir: 'server' },
  { dir: 'plugin' },
  { dir: 'editors/language-server' },
  { dir: 'create' },
  // The siblings, last: nothing above needs them, so if one fails, the rest are already out.
  { dir: 'sync' },
  { dir: 'actions' },
  // After Actions: it reads an action's answer through the app's createActions().
  { dir: 'router' },
  // After the runtime and the compiler, its peers.
  { dir: 'native' },
];

const manifest = (dir) => JSON.parse(readFileSync(join(repo, dir, 'package.json'), 'utf8'));
const version = manifest('runtime').version;
const mismatched = packages.filter(({ dir }) => manifest(dir).version !== version).map(({ dir }) => `${dir} is ${manifest(dir).version}`);
if (mismatched.length) throw new Error(`publish: every package should be ${version}: ${mismatched.join(', ')}`);

// Actions checks out the pushed commit, not the branch: its ref says which branch it was pushed to.
const branch = actions ? process.env.GITHUB_REF_NAME : execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim();
if (!dry && branch !== 'main') throw new Error(`publish: run this on main (you're on ${branch}); merge the release PR and pull first`);
if (!dry && dirty) throw new Error(`publish: the working tree has uncommitted changes:\n${dirty}`);

// A prerelease (6.0.0-rc.0) goes out under the `next` tag, so `npm install` keeps the last release;
// npm 11 refuses to publish one without a tag.
const prerelease = version.includes('-');

const published = (name) => npm(['view', `${name}@${version}`, 'version'], repo, 'pipe').stdout.trim() === version;

console.log(`publish: ${version}${prerelease ? ' (prerelease, tag next)' : ''}${dry ? ' (dry run)' : ''}`);
for (const { dir, build } of packages) {
  const { name } = manifest(dir);
  if (!dry && published(name)) { console.log(`publish: ${name}@${version} is already on npm, skipping`); continue; }
  const cwd = join(repo, dir);
  if (build && npm(['run', 'build'], cwd).status !== 0) throw new Error(`publish: building ${name} failed`);
  console.log(`publish: ${name}@${version}`);
  if (npm(['publish', '--access', 'public', ...(prerelease ? ['--tag', 'next'] : []), ...(actions ? ['--provenance'] : []), ...(dry ? ['--dry-run'] : [])], cwd).status !== 0) {
    throw new Error(`publish: ${name} failed; fix it and run this again (packages already on npm are skipped)`);
  }
}
console.log(actions ? 'publish: done.' : `publish: done. The release workflow tags v${version} and makes the GitHub release when this is on main; by hand: tag v${version} on main, then \`npm run package\` in editors/vscode and upload the .vsix.`);
