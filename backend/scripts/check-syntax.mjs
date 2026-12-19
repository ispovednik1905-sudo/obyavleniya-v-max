import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const roots = ['src', 'test', 'scripts'];
let failed = false;
let checked = 0;

function walk(directory) {
  for (const entry of readdirSync(directory)) {
    const fullPath = join(directory, entry);
    if (statSync(fullPath).isDirectory()) {
      walk(fullPath);
    } else if (fullPath.endsWith('.js') || fullPath.endsWith('.mjs')) {
      const result = spawnSync(process.execPath, ['--check', fullPath], { stdio: 'inherit' });
      checked += 1;
      if (result.status !== 0) failed = true;
    }
  }
}

for (const root of roots) {
  try {
    walk(root);
  } catch {
    // Optional directories are skipped.
  }
}

if (failed) {
  console.error('Syntax check failed');
  process.exit(1);
}
console.log(`Syntax check passed for ${checked} files`);