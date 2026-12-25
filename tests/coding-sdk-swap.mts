/**
 * Embedding the local SDK or taking it out is no change of the app's code; another SDK version or package is.
 *
 * Run: npx tsx tests/coding-sdk-swap.mts
 */
import { swapFile, withoutSwap } from '@/lib/modules/coding/sdk-swap'

let n = 0
let bad = 0
const ok = (v: boolean, m: string) => {
  n++
  if (!v) {
    bad++
    console.log('FAIL', m)
  }
}
const released = (v: string) => `packages:\n  MatrixRustSDK:\n    url: https://github.com/o/matrix-rust-components-swift\n    exactVersion: ${v}\n    # path: ../sdk\n  Compound:\n    path: compound-ios\n`
const local = `packages:\n  MatrixRustSDK:\n    path: /x/matrix-rust-sdk # SDK-LOCAL — app nhúng\n    # SDK-LOCAL-ORIG url: https://github.com/o/matrix-rust-components-swift\n    # SDK-LOCAL-ORIG exactVersion: 1.0\n    # path: ../sdk\n  Compound:\n    path: compound-ios\n`
const yml = (t: string) => withoutSwap('project.yml', t)
ok(yml(local) === released('1.0'), 'embedded reads as the released one')
ok(yml(released('1.0')) === released('1.0'), 'not embedded: untouched')
ok(yml(local) !== yml(released('1.1')), 'a new version is a change')

const resolved = 'App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved'
const res = (hash: string, pins: Array<[string, string]>) => JSON.stringify({ ...(hash ? { originHash: hash } : {}), pins: pins.map(([identity, version]) => ({ identity, state: { version } })), version: 3 })
ok(withoutSwap(resolved, res('a', [['viptalk-matrix-rust-components-swift', '1'], ['webrtc', '2']])) === withoutSwap(resolved, res('', [['webrtc', '2']])), 'the SDK pin and the hash do not count')
ok(withoutSwap(resolved, res('a', [['webrtc', '2']])) !== withoutSwap(resolved, res('a', [['webrtc', '3']])), 'another package does')
ok(withoutSwap('App.xcodeproj/project.pbxproj', 'x') === null, 'the generated project has nothing of its own')
ok(swapFile(resolved) && swapFile('project.yml') && !swapFile('App/Sources/A.swift') && !swapFile('Tools/project.yml'), 'which files')

console.log(bad ? `${bad}/${n} failed` : `sdk-swap: ${n} ok`)
process.exit(bad ? 1 : 0)
