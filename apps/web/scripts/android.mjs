import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const [variant, action] = process.argv.slice(2);
if (!['debug', 'release'].includes(variant) || !['sync', 'build'].includes(action)) {
  throw new Error('Use the android npm scripts to sync or build.');
}
const web = fileURLToPath(new URL('..', import.meta.url));
const android = fileURLToPath(new URL('../android', import.meta.url));
const env = { ...process.env, QUIETLY_ANDROID_VARIANT: variant };
const require = createRequire(import.meta.url);

function run(command, args, cwd = web) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(process.execPath, [process.env.npm_execpath, 'run', 'build']);
run(process.execPath, [require.resolve('@capacitor/cli/bin/capacitor'), 'sync', 'android']);
if (action === 'build') {
  const task = variant === 'debug' ? 'assembleDebug' : 'assembleRelease';
  if (process.platform === 'win32') run('cmd.exe', ['/d', '/s', '/c', 'gradlew.bat ' + task], android);
  else run('sh', ['gradlew', task], android);
}
