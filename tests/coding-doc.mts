/**
 * Documents to Confluence: markdown → storage, and the write guard (create /
 * update only with the user's confirmation, never delete).
 *
 * Run: npx tsx tests/coding-doc.mts
 */
import { docHash, markdownToStorageDoc, stripFrontMatter } from '@/lib/modules/coding/doc-storage'
import { ForbiddenAction, assertCodingConfluence } from '@/lib/modules/coding/guard'
import { cleanSvg, docImages } from '@/lib/modules/coding/model'

let n = 0
let bad = 0
function eq(a: unknown, b: unknown, m: string) {
  n++
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    bad++
    console.log('FAIL', m, '\n  got: ', JSON.stringify(a), '\n  want:', JSON.stringify(b))
  }
}
const blocked = (m: string, p: string, a?: { create?: boolean; update?: string }) => {
  try {
    assertCodingConfluence(m, p, a)
    return false
  } catch (e) {
    return e instanceof ForbiddenAction
  }
}

eq(markdownToStorageDoc('# Tiêu đề\n\nĐoạn **đậm** và `code`.'), '<h1>Tiêu đề</h1><p>Đoạn <strong>đậm</strong> và <code>code</code>.</p>', 'heading + paragraph')
eq(markdownToStorageDoc('| A | B |\n|---|---|\n| 1 | <x> |'), '<table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>&lt;x&gt;</td></tr></tbody></table>', 'table escaped')
eq(markdownToStorageDoc('- a\n  - a1\n- b'), '<ul><li>a<ul><li>a1</li></ul></li><li>b</li></ul>', 'nested list')
eq(markdownToStorageDoc('1. x\n2. y'), '<ol><li>x</li><li>y</li></ol>', 'ordered list')
eq(markdownToStorageDoc('```swift\nlet a = 1\n```').includes('ac:name="language">swift<'), true, 'code block language')
eq(markdownToStorageDoc('---'), '<hr />', 'rule')
eq(markdownToStorageDoc('[Jira](https://x.atlassian.net/browse/VT-1)'), '<p><a href="https://x.atlassian.net/browse/VT-1">Jira</a></p>', 'link')
eq(stripFrontMatter('---\nowner: a\n---\n# T'), '# T', 'front matter')
eq(docHash('abc') === docHash('abc') && docHash('abc') !== docHash('abd'), true, 'hash stable')

eq(blocked('GET', '/wiki/api/v2/pages/123'), false, 'read')
eq(blocked('POST', '/wiki/api/v2/pages'), true, 'create without approval')
eq(blocked('POST', '/wiki/api/v2/pages', { create: true }), false, 'create approved')
eq(blocked('PUT', '/wiki/api/v2/pages/123', { update: '123' }), false, 'update the approved page')
eq(blocked('PUT', '/wiki/api/v2/pages/124', { update: '123' }), true, 'update another page')
eq(blocked('PUT', '/wiki/api/v2/pages/123'), true, 'update without approval')
eq(blocked('DELETE', '/wiki/api/v2/pages/123', { update: '123' }), true, 'delete never')
eq(blocked('POST', '/wiki/api/v2/footer-comments', { create: true }), true, 'no comments from here')
eq(blocked('POST', '/rest/api/3/issue', { create: true }), true, 'not confluence')
eq(blocked('PUT', '/wiki/rest/api/content/123/child/attachment', { update: '123' }), false, 'attach to the confirmed page')
eq(blocked('PUT', '/wiki/rest/api/content/124/child/attachment', { update: '123' }), true, 'attach to another page')
eq(blocked('DELETE', '/wiki/rest/api/content/123/child/attachment/att1', { update: '123' }), true, 'never delete attachments')

eq(markdownToStorageDoc('Xem ![Màn sửa folder](mockups/folder-edit.svg) nhé'), '<p>Xem <ac:image ac:alt="Màn sửa folder" ac:width="420"><ri:attachment ri:filename="folder-edit.svg" /></ac:image> nhé</p>', 'inline image → attachment')
eq(markdownToStorageDoc('![Màn sửa folder](mockups/folder-edit.svg)'), '<table data-layout="default"><tbody><tr><td class="highlight-grey" data-highlight-colour="grey" style="text-align: center; vertical-align: top;"><p style="text-align: center;"><ac:image ac:align="center" ac:border="true" ac:width="260" ac:alt="Màn sửa folder"><ri:attachment ri:filename="folder-edit.svg" /></ac:image></p><p style="text-align: center;"><sub>Màn sửa folder</sub></p></td></tr></tbody></table>', 'one image → bordered, on a grey cell, with caption')
eq((markdownToStorageDoc('![A](mockups/a.png)\n![B](mockups/b.png)').match(/ac:border="true"/g) ?? []).length, 2, 'every screen has a border')
{
  const g = markdownToStorageDoc('Đoạn đầu\n\n![A](mockups/a.png)\n\n![B — **mới**](mockups/b.png)\n![C](mockups/c.png)\n\n![D](refs/d.jpg)\n\nĐoạn sau')
  eq(g.startsWith('<p>Đoạn đầu</p><table data-layout="default"><tbody><tr>'), true, 'images in a row → one table after the paragraph')
  eq((g.match(/<tr>/g) ?? []).length, 2, '4 images → 2 rows of 3')
  eq((g.match(/<sub>/g) ?? []).length, 4, 'a caption per image')
  eq(g.includes('<sub>B — <strong>mới</strong></sub>'), true, 'caption keeps inline marks')
  eq(g.endsWith('</tbody></table><p>Đoạn sau</p>'), true, 'paragraph after the gallery')
}
eq(markdownToStorageDoc('![x](https://evil.example/a.png)'), '<p>!<a href="https://evil.example/a.png">x</a></p>', 'outside image stays a link')
eq(docImages('a ![A](mockups/a.png) b ![B](refs/b.jpg) ![A](mockups/a.png) ![C](../c.png)'), [{ alt: 'A', rel: 'mockups/a.png' }, { alt: 'B', rel: 'refs/b.jpg' }], 'images of the document')
eq(cleanSvg('<svg onload="x()"><script>alert(1)</script><a href="https://e.x">l</a><use href="#ok"/><rect style="fill:url(https://e.x)"/></svg>'), '<svg><a>l</a><use href="#ok"/><rect style="fill:none"/></svg>', 'svg sanitized')

eq(markdownToStorageDoc('~~Q10~~ đã chốt'), '<p><s>Q10</s> đã chốt</p>', 'strikethrough')

console.log(bad ? `${bad}/${n} FAILED` : `coding doc: ${n} ok`)
if (bad) process.exit(1)
