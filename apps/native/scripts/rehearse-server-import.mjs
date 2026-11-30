// Used by scripts/release/rehearse-compose-to-desktop.sh: runs the CLI's server import
// against a desktop runtime container in place of the WSL distribution.
//   node rehearse-server-import.mjs CONTAINER DUMP ENV_FILE
import { spawn } from 'node:child_process'
import { importServer } from '../desktop/server-import.mjs'

const [container, dump, envFile] = process.argv.slice(2)
const start = action => spawn(process.env.DOCKER_CLI || 'docker', ['exec', '-i', container,
  '/usr/local/bin/python', '/opt/opengtm/maintenance.py', action], { stdio: 'pipe' })
try {
  console.log(JSON.stringify(await importServer(dump, envFile, start)))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
