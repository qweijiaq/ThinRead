/**
 * HTML 文本/属性转义（`src/lib` 内的唯一实现）。
 *
 * 输出会被写进 `innerHTML` / `dangerouslySetInnerHTML`（CodeBlock.tsx、enhance-code-blocks.ts）
 * 和发布页的 `<meta content="...">`、属性值（blog-export.ts）。此前每个调用方各抄一份，
 * 且都没有转义单引号——属性用单引号书写或后续复用到属性上下文时就是一个 XSS 缺口。
 *
 * 覆盖五个字符（`& < > " '`）：`&#39;` 而不是 `&apos;`，后者在 HTML4 文档类型下不被识别。
 * `&` 必须最先替换，否则后续替换产生的实体自身会被二次转义。
 *
 * 注意：`electron/ai/translate.ts`、`electron/parsers/pdf.ts` 里还有两份同名实现（主进程
 * 不与渲染层共享本文件），改动这里不会同步过去。
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
