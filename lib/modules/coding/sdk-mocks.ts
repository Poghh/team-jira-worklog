import { existsSync } from 'node:fs'
import path from 'node:path'

const OUT = 'SDKMocks/Sources/Generated/SDKGeneratedMocks.swift'
const TEMPLATE = 'Tools/Sourcery/SDKAutoMockable.stencil'
const AUTO = 'Tools/Sourcery/AutoMockableConfig.yml'

/**
 * iOS Lite keeps mocks generated from the SDK's Swift API and from the app's own protocols: the agent generates them
 * again when either changes. '' for a repo without them.
 *
 * `swift run tools generate-sdk-mocks local` reads the SDK clone next to the user's own checkout, which a task worktree
 * has not (and whose bindings may be of another version); with a version it downloads element-hq's package, not the
 * fork's. So the agent runs the very command that tool runs, on the bindings of the SDK the worktree really builds with.
 */
export function sdkMockRule(workdir: string): string {
  if (!workdir || !existsSync(path.join(workdir, OUT)) || !existsSync(path.join(workdir, TEMPLATE))) return ''
  return [
    `- Mock sinh tự động — BẮT BUỘC sinh lại trong cùng lượt, trước khi build / chạy test:`,
    `  - **SDK đổi** (đổi version SDK trong project.yml, nhúng SDK local, hoặc SDK local build lại): sinh lại \`${OUT}\` bằng \`sourcery --sources <thư mục Swift của SDK> --templates ${TEMPLATE} --output ${OUT}\` (chính là việc \`swift run tools generate-sdk-mocks local\` làm; không gọi lệnh đó ở đây: \`local\` đọc bản SDK cạnh repo gốc, còn truyền version thì tải SDK của element-hq). Thư mục Swift của SDK: đang nhúng SDK local (\`path:\` trong project.yml) → \`<path>/bindings/apple/generated/swift\`; đang ghim version → \`SourcePackages/checkouts/*components-swift/Sources/MatrixRustSDK\` trong derivedDataPath bạn vừa resolve package. Kiểm \`git -C <checkout> log -1\` đúng version đang ghim rồi mới sinh: bản checkout cũ cho ra mock sai.`,
    existsSync(path.join(workdir, AUTO)) ? `  - **Protocol \`AutoMockable\` của app đổi**: \`sourcery --config ${AUTO}\`.` : '',
    `  - Không sửa tay file mock sinh ra. File đổi thì đưa vào \`commits\`: mock SDK đi cùng commit đổi version SDK; mock của app đi cùng commit đổi protocol. Sinh lại mà không đổi gì thì ghi một câu trong trả lời.`,
  ]
    .filter(Boolean)
    .join('\n')
}
