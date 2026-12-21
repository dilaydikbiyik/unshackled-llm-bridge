import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runCli } from './cli';
import { startMcpStdioServer } from './mcp-server';

const args = process.argv.slice(2);
if (args[0] === 'mcp') {
  startMcpStdioServer({ cwd: process.cwd() });
} else {
  const here = dirname(fileURLToPath(import.meta.url));
  const result = runCli(args, {
    cwd: process.cwd(),
    mcpScriptPath: join(here, 'mcp.mjs'),
    nativeHostScriptPath: join(here, 'native-host.mjs'),
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
