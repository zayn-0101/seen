import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 只在临时项目内模拟 macOS 工具，不编译应用、不访问钥匙串、不挂载镜像。
function releaseFixture() {
  const root = mkdtempSync(join(tmpdir(), 'seen-release-'))
  for (const dir of ['scripts', 'menubar', 'dist', 'bin']) mkdirSync(join(root, dir))
  const script = join(root, 'scripts/make-release.sh')
  copyFileSync(new URL('../../scripts/make-release.sh', import.meta.url), script)
  writeFileSync(join(root, 'package.json'), '{"version":"0.6.0"}')
  const name = 'Seen-v0.6.0.dmg'
  const target = join(root, 'dist', name)
  writeFileSync(target, 'previous')
  const fake = (file, body) =>
    writeFileSync(join(root, file), '#!/bin/bash\nset -eu\n' + body + '\n', { mode: 0o755 })
  fake(
    'menubar/build.sh',
    [
      'app="$SEEN_DIST_DIR/Seen.app/Contents"',
      'mkdir -p "$app/MacOS" "$app/Resources/runtime"',
      'touch "$app/MacOS/Seen" "$app/Resources/runtime/node-arm64" "$app/Resources/runtime/node-x64"',
    ].join('\n')
  )
  fake('bin/ditto', 'cp -R "$3" "$4"')
  fake('bin/codesign', 'test "$FAIL" != sign')
  fake(
    'bin/plutil',
    'if [ "$2" = LSMinimumSystemVersion ]; then echo 13.5; elif [ "$FAIL" = version ]; then echo 0.5.26; else echo 0.6.0; fi'
  )
  fake(
    'bin/otool',
    [
      'test -f "${!#}"',
      'case "$FAIL:${!#}" in',
      '  minos:*/node-x64) echo "minos 13.12" ;;',
      '  unknown:*/node-arm64) echo "sdk 15.4" ;;',
      '  *:*/Seen) echo "minos 13.0" ;;',
      '  *) echo "minos 13.5" ;;',
      'esac',
    ].join('\n')
  )
  fake(
    'bin/hdiutil',
    [
      'case "$1" in',
      '  create) test -L "$5/Applications"; test -d "$5/Seen.app"; printf candidate > "${!#}" ;;',
      '  verify) test -s "$2"; test "$FAIL" != verify ;;',
      '  *) exit 2 ;;',
      'esac',
    ].join('\n')
  )
  const run = (fail = '', ...args) =>
    spawnSync('/bin/bash', [script, ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 8000,
      env: {
        PATH: join(root, 'bin') + ':' + process.env.PATH,
        LC_ALL: process.env.LC_ALL || process.env.LANG || 'en_US.UTF-8',
        FAIL: fail,
        SEEN_DIST_DIR: 'custom',
      },
    })
  return { root, name, target, run }
}

test('打包拒绝未知参数，签名、版本、最低系统或镜像校验失败时保留同名安装包', () => {
  const { run, target } = releaseFixture()
  assert.equal(run('', '--arch=typo').status, 2)
  for (const fail of ['sign', 'version', 'minos', 'unknown', 'verify']) {
    const result = run(fail)
    assert.equal(result.status, 1, result.stderr)
    assert.equal(readFileSync(target, 'utf8'), 'previous')
  }
})

test('同版本打包成功后新旧镜像分开存放，只收录应用和 Applications 链接', () => {
  const { root, name, target, run } = releaseFixture()
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /[a-f0-9]{64}\s+dist\/Seen-v0\.6\.0\.dmg/)
  assert.equal(readFileSync(target, 'utf8'), 'candidate')
  const build = join(root, 'menubar/build')
  const [work] = readdirSync(build)
  assert.deepEqual(readdirSync(join(build, work, 'image')).sort(), ['Applications', 'Seen.app'])
  assert.equal(readFileSync(join(build, work, 'previous-' + name), 'utf8'), 'previous')
})
