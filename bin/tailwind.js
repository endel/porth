// A stylesheet compiled by the project's own Tailwind (v4), as @tailwindcss/vite does in a production build: its
// @imports inlined, its utilities made for the class names the project's files use. bin/porth.js runs this as a
// process of its own, since the compiler is asynchronous and the build's module pass is not.
//
//   node tailwind.js <stylesheet> <project root>
//
// Prints the stylesheet; exits with 2 where the project has no Tailwind to compile it with.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const [ sheet, root ] = process.argv.slice(2);

// the compiler and the scanner are the dependencies of whichever integration the project installed
const find = name => {
  const from = createRequire(sheet);
  for (const via of [ null, '@tailwindcss/vite', '@tailwindcss/postcss', '@tailwindcss/cli' ]) {
    try {
      return (via === null ? from : createRequire(from.resolve(via))).resolve(name);
    } catch {}
  }
  return null;
};
const nodeFile = find('@tailwindcss/node'), oxideFile = find('@tailwindcss/oxide');
if (!nodeFile || !oxideFile) process.exit(2);

const { compile, optimize, Features } = await import(pathToFileURL(nodeFile).href);
const { Scanner } = await import(pathToFileURL(oxideFile).href);

const compiler = await compile(fs.readFileSync(sheet, 'utf8'), { base: path.dirname(sheet), shouldRewriteUrls: true, onDependency() {} });
let candidates = [];
if (compiler.features & Features.Utilities) {
  const sources = (compiler.root === 'none' ? [] : compiler.root === null ? [ { base: root, pattern: '**/*', negated: false } ] : [ { ...compiler.root, negated: false } ]).concat(compiler.sources);
  candidates = new Scanner({ sources }).scan();
}
// lightningcss: nesting and the newer colour functions written out for engines that lack them
const { code } = optimize(compiler.build(candidates), { minify: false });
process.stdout.write(code);
