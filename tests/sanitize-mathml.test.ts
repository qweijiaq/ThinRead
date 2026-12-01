import assert from 'node:assert/strict'
import test from 'node:test'

import { htmlToText, sanitizeChapterHtml } from '../electron/html.js'

const FRACTION =
  '<p>其中 <math xmlns="http://www.w3.org/1998/Math/MathML" display="inline"><mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mn>2</mn></mfrac></math> 为均值。</p>'

test('keeps inline MathML structure and text through sanitization', () => {
  const out = sanitizeChapterHtml(FRACTION)
  assert.match(out, /<math/)
  assert.match(out, /<mfrac>/)
  assert.match(out, /<mi>a<\/mi>/)
  assert.match(out, /<mn>2<\/mn>/)
  assert.match(out, /为均值/)
})

test('a MathML-only paragraph is not sanitized into nothing (integrity false-kill)', () => {
  const html =
    '<p><math display="block"><mrow><msqrt><mrow><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><mn>1</mn></mrow></msqrt></mrow></math></p>'
  const out = sanitizeChapterHtml(html)
  assert.ok(out.trim().length > 0, '公式段被吃空')
  assert.match(out, /<msqrt>/)
  assert.match(out, /<msup><mi>x<\/mi><mn>2<\/mn><\/msup>/)
  // 完整性校验依赖正文文本：公式里的字符必须留在 htmlToText 输出中。
  const text = htmlToText(out)
  assert.match(text, /x/)
  assert.match(text, /2/)
  assert.match(text, /1/)
})

test('keeps MathML tables and spacing elements with their layout attributes', () => {
  const html =
    '<math display="block"><mtable columnalign="right center left" rowspacing="2px">' +
    '<mtr><mtd><mi>x</mi></mtd><mtd><mo>=</mo></mtd><mtd><mn>3</mn></mtd></mtr>' +
    '<mtr><mtd><mspace width="1ex" height="2px"></mspace></mtd><mtd><mtext>单位：米</mtext></mtd></mtr>' +
    '</mtable></math>'
  const out = sanitizeChapterHtml(html)
  assert.match(out, /<mtable[^>]*columnalign="right center left"/)
  assert.match(out, /rowspacing="2px"/)
  assert.match(out, /<mtr>/)
  assert.match(out, /<mtd>/)
  assert.match(out, /<mspace[^>]*width="1ex"/)
  assert.match(out, /<mtext>单位：米<\/mtext>/)
  assert.match(out, /<mn>3<\/mn>/)
})

test('keeps script-level constructs (msubsup/munderover/menclose) intact', () => {
  const html =
    '<math><msubsup><mi>a</mi><mn>1</mn><mn>2</mn></msubsup>' +
    '<munderover><mo>&#x2211;</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover>' +
    '<menclose notation="box"><mi>S</mi></menclose></math>'
  const out = sanitizeChapterHtml(html)
  assert.match(out, /<msubsup>/)
  assert.match(out, /<munderover>/)
  assert.match(out, /<menclose notation="box">/)
})

test('strips scripts and event handlers from inside MathML', () => {
  const html =
    '<math><mtext><script>alert(1)</script></mtext>' +
    '<mi onclick="evil()">x</mi>' +
    '<mn onmouseover="evil()" style="color:red">2</mn>' +
    '<ms href="javascript:evil()">s</ms></math>'
  const out = sanitizeChapterHtml(html)
  assert.doesNotMatch(out, /<script/)
  assert.doesNotMatch(out, /alert\(1\)/)
  assert.doesNotMatch(out, /onclick/)
  assert.doesNotMatch(out, /onmouseover/)
  assert.doesNotMatch(out, /javascript:/)
  assert.doesNotMatch(out, /style=/)
  // 数学内容本体保留。
  assert.match(out, /<mi>x<\/mi>/)
  assert.match(out, /<mn>2<\/mn>/)
})

test('maction stays out of the whitelist and re-sanitizing is idempotent', () => {
  const html =
    '<math><maction actiontype="toggle"><mi>a</mi><mi>b</mi></maction>' +
    '<mfrac><mn>1</mn><mn>2</mn></mfrac></math>'
  const once = sanitizeChapterHtml(html)
  assert.doesNotMatch(once, /<maction/)
  assert.doesNotMatch(once, /actiontype/)
  assert.match(once, /<mfrac>/)
  assert.equal(sanitizeChapterHtml(once), once)
})
