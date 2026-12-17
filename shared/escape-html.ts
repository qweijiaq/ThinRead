/**
 * HTML 文本/属性转义（主进程与渲染层共用的唯一实现）。
 *
 * 输出会被写进 `innerHTML` / `dangerouslySetInnerHTML`、发布页的 `<meta content="...">`、
 * 属性值以及导入生成的章节 HTML。覆盖五个字符（`& < > " '`）：`&#39;` 而不是 `&apos;`，
 * 后者在 HTML4 文档类型下不被识别。`&` 必须最先替换，否则后续替换产生的实体自身会被二次转义。
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
