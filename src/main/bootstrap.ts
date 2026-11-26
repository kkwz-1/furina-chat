import electron from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Set the Pi helper path before importing its SDK. Packaged runs never download tools.
process.env.PI_CODING_AGENT_DIR = electron.app.isPackaged
  ? join(process.resourcesPath, 'pi-tools')
  : join(dirname(fileURLToPath(import.meta.url)), '../../.cache/pi-tools')
process.env.PI_OFFLINE = '1'
await import('./index')
