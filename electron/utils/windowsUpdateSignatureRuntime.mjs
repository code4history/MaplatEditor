import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import process from 'node:process'
import { win32 as path } from 'node:path'

// The upstream verifier (electron-updater 6.8.10) hardcodes 20s and can fail open
// after errors. It has no timeout option, so retain its Status/Path/DN checks here.
// Windows 11 arm64 CI took 39.5s / 24.7s (x64: 4.9s); allow 120s for slower hosts.
// https://github.com/code4history/MaplatEditor/actions/runs/42280636266
export const SIGNATURE_TIMEOUT_MS = 120_000

// Allowed issuer thumbprints, copied from scripts/win-sign/signer-identity.json
// (artifact-signing.issuerAllow). The leaf and its direct issuer rotate quickly, so the
// verifier only requires one of these to appear in the chain at index 2 or above
// (0 = leaf, 1 = direct issuer). scripts/windows-update-signature-smoke.mjs asserts that
// this list stays in sync with the identity file.
export const UPDATE_ISSUER_THUMBPRINTS = Object.freeze([
  '8E750F459DAF9A79D6370DB747AD2226866AD818',
  'F40042E2E5F7E8EF8189FED15519AECE42C3BFA2',
])

/** @param {string[]} publisherNames @param {string} file @returns {Promise<string|null>} */
export const verifyWindowsUpdateSignature = (publisherNames, file) => {
  // Only base64 data enters the script: quotes (including PowerShell smart quotes),
  // backticks, $, %, & and Unicode in paths cannot become code. No cmd.exe shell.
  // -EncodedCommand expects UTF-16LE; explicitly output UTF-8 instead of using chcp.
  const encodedPath = Buffer.from(file, 'utf16le').toString('base64')
  const command = [
    "$ProgressPreference = 'SilentlyContinue'",
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    `$updatePath = [System.Text.Encoding]::Unicode.GetString([System.Convert]::FromBase64String('${encodedPath}'))`,
    // Chain is built with RevocationMode NoCheck and attached as an extra property so the
    // original Status/Path/SignerCertificate serialization stays untouched (Status must keep
    // the same value the upstream verifier compares). Same shape as
    // scripts/win-sign/signer-identity.cjs (PS_AUTHENTICODE). The certificates bundled in the
    // signature go into ExtraStore first so chain building finds its intermediates without a
    // network fetch (corporate proxies that block AIA must not reject a genuine update).
    '$signature = Get-AuthenticodeSignature -LiteralPath $updatePath',
    '$chainThumbs = @()',
    'if ($signature.SignerCertificate) {',
    '  $chain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()',
    "  $chain.ChainPolicy.RevocationMode = 'NoCheck'",
    '  $bundled = @()',
    '  try {',
    '    Add-Type -AssemblyName System.Security',
    '    $bytes = [System.IO.File]::ReadAllBytes($updatePath)',
    '    $pe = [System.BitConverter]::ToInt32($bytes, 0x3C)',
    '    $opt = $pe + 24',
    '    $dirs = $opt + $(if ([System.BitConverter]::ToUInt16($bytes, $opt) -eq 0x20B) { 112 } else { 96 })',
    '    if ([System.BitConverter]::ToUInt32($bytes, $dirs - 4) -gt 4) {',
    '      $off = [int][System.BitConverter]::ToUInt32($bytes, $dirs + 32)',
    '      $size = [int][System.BitConverter]::ToUInt32($bytes, $dirs + 36)',
    '      if ($off -gt 0 -and $size -gt 8) {',
    '        $len = [int][System.BitConverter]::ToUInt32($bytes, $off) - 8',
    '        if ($len -gt ($size - 8)) { $len = $size - 8 }',
    '        if ($len -gt 0) {',
    '          $pkcs7 = [byte[]]::new($len)',
    '          [System.Array]::Copy($bytes, $off + 8, $pkcs7, 0, $len)',
    '          $cms = [System.Security.Cryptography.Pkcs.SignedCms]::new()',
    '          $cms.Decode($pkcs7)',
    '          $bundled = @($cms.Certificates)',
    '        }',
    '      }',
    '    }',
    '  } catch { }',
    '  foreach ($c in $bundled) { [void]$chain.ChainPolicy.ExtraStore.Add($c) }',
    '  [void]$chain.Build($signature.SignerCertificate)',
    '  $chainThumbs = @($chain.ChainElements | ForEach-Object { $_.Certificate.Thumbprint })',
    '}',
    '$signature | Add-Member -NotePropertyName Chain -NotePropertyValue $chainThumbs -PassThru -Force | ConvertTo-Json -Compress',
  ].join('\n')

  // Windows environment names are case-insensitive. Remove every spelling.
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'psmodulepath') delete env[key]
  }
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

  return new Promise((resolve, reject) => {
    execFile(executable, [
      '-NoProfile', '-NonInteractive', '-InputFormat', 'None',
      '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64'),
    ], {
      timeout: SIGNATURE_TIMEOUT_MS,
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      // Match upstream's reset of inherited module paths, without modifying our env.
      env,
    }, (error, stdout, stderr) => {
      // Never use upstream's old-Windows / ConvertTo-Json fallback to skip validation.
      if (error) { reject(error); return }
      if (stderr) { reject(new Error(`Cannot verify update signature: ${stderr}`)); return }
      try {
        const data = JSON.parse(stdout.replace(/^\uFEFF/, ''))
        if (!data || typeof data !== 'object' || Array.isArray(data) || !('Status' in data)) {
          throw new Error('Invalid update signature response')
        }
        if (data.Status !== 0) {
          resolve(`Update signature is not valid (status: ${data.Status})`)
          return
        }
        // Unlike upstream, missing Path is also an error, never a skipped check.
        if (typeof data.Path !== 'string' || !data.Path || path.normalize(data.Path) !== path.normalize(file)) {
          throw new Error('Signature verification returned a different or missing update path')
        }
        if (typeof data.SignerCertificate?.Subject !== 'string' || !data.SignerCertificate.Subject) {
          throw new Error('Signature verification returned no certificate subject')
        }
        const subject = parseDn(data.SignerCertificate.Subject)
        const matches = publisherNames.some((name) => {
          const dn = parseDn(name)
          // Same upstream rules: all configured DN keys, or legacy CN-only match.
          // Do not normalize attribute names (e.g. S and ST are different).
          return dn.size
            ? [...dn].every(([key, value]) => subject.get(key) === value)
            : name === subject.get('CN')
        })
        if (!matches) {
          resolve(`Update publisher does not match: ${publisherNames.join(' | ')}`)
          return
        }
        // Subject alone cannot tell our signing chain from another certificate that repeats
        // the same Distinguished Name. Require one allowed issuer thumbprint at chain index
        // 2 or above. A chain that PowerShell could not build is never accepted.
        const raw = data.Chain
        const chain = (Array.isArray(raw) ? raw : (raw ? [raw] : [])).map((t) => String(t).trim().toUpperCase())
        const upper = chain.slice(2)
        const allowed = new Set(UPDATE_ISSUER_THUMBPRINTS)
        if (!upper.some((t) => allowed.has(t))) {
          resolve(`Update signer chain does not include a trusted issuer thumbprint: ${chain.join(' | ') || '(no chain)'}`)
          return
        }
        resolve(null)
      } catch (error) {
        reject(error)
      }
    })
  })
}

// builder-util-runtime 9.7.0 out/rfc2253Parser.js (MIT), also copied in
// scripts/win-sign/updater-publisher-match.cjs. Keep the parsing semantics intact.
// It is a transitive dependency only; do not rely on package-manager hoisting.
// Unit tests compare the resulting publisher decisions against the installed parser.
/** @param {string} seq @returns {Map<string, string>} */
function parseDn(seq) {
  let quoted = false
  let key = null
  let token = ''
  let nextNonSpace = 0
  seq = seq.trim()
  const result = new Map()
  for (let i = 0; i <= seq.length; i++) {
    if (i === seq.length) {
      if (key !== null) result.set(key, token)
      break
    }
    const ch = seq[i]
    if (quoted) {
      if (ch === '"') {
        quoted = false
        continue
      }
    } else {
      if (ch === '"') {
        quoted = true
        continue
      }
      if (ch === '\\') {
        i++
        const ord = parseInt(seq.slice(i, i + 2), 16)
        if (Number.isNaN(ord)) {
          token += seq[i]
        } else {
          i++
          token += String.fromCharCode(ord)
        }
        continue
      }
      if (key === null && ch === '=') {
        key = token
        token = ''
        continue
      }
      if (ch === ',' || ch === ';' || ch === '+') {
        if (key !== null) result.set(key, token)
        key = null
        token = ''
        continue
      }
    }
    if (ch === ' ' && !quoted) {
      if (token.length === 0) continue
      if (i > nextNonSpace) {
        let j = i
        while (seq[j] === ' ') j++
        nextNonSpace = j
      }
      if (nextNonSpace >= seq.length
        || seq[nextNonSpace] === ','
        || seq[nextNonSpace] === ';'
        || (key === null && seq[nextNonSpace] === '=')
        || (key !== null && seq[nextNonSpace] === '+')) {
        i = nextNonSpace - 1
        continue
      }
    }
    token += ch
  }
  return result
}
