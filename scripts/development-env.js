const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

/** Parse local dotenv files without mutating the parent process or logging values. */
function readEnvFile(filename) {
  try {
    return parseEnv(fs.readFileSync(filename, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`Unable to read local configuration: ${path.basename(filename)}`, { cause: error });
  }
}

function readEnvValue(filename, name) {
  return readEnvFile(filename)[name]?.trim() || undefined;
}

function resolvePython(root = process.cwd(), environment = process.env) {
  if (environment.BARION_PYTHON?.trim()) return environment.BARION_PYTHON.trim();
  const candidates = [path.join(root, '.venv', 'Scripts', 'python.exe'), path.join(root, '.venv', 'bin', 'python')];
  return candidates.find((candidate) => fs.existsSync(candidate)) || 'python';
}

function metroWorkerCount(environment = process.env) {
  const count = Number(environment.BARION_METRO_MAX_WORKERS || 2);
  if (!Number.isInteger(count) || count < 1 || count > 16) {
    throw new Error('BARION_METRO_MAX_WORKERS must be an integer between 1 and 16.');
  }
  return String(count);
}

module.exports = { readEnvFile, readEnvValue, resolvePython, metroWorkerCount };
