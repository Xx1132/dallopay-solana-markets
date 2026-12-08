// Publish only the judge interface, its pure modules and the archived public proof.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'dist-demo');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const asset of ['index.html', 'field.css', 'styles.css', 'dashboard.js', 'trust.js', 'i18n.js', 'dallopay-icon.svg',
  'judge/devnet-audit.js', 'fonts/dallopay-sans.woff2', 'fonts/LICENSE.txt']) {
  await cp(join(root, 'public', asset), join(out, asset));
}
for (const name of ['amount', 'canonical-json', 'payout', 'judge-simulation', 'merchant-checkout']) {
  const source = await readFile(join(root, 'src', name + '.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  });
  await writeFile(join(out, name + '.js'), outputText);
}
await cp(join(root, 'docs/devnet-receipt.json'), join(out, 'devnet-receipt.json'));
console.log('Built public judge dashboard in dist-demo/');
