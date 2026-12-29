/**
 * tests/transform.spec.js
 *
 * Unit tests for src/utils/transform.js — the one place third-party HTML is
 * rewritten and split before Base.astro re-hosts it.
 *
 * These run against the function, not the built site, because the interesting
 * inputs are the ones no fixture app happens to ship: a `</body>` inside a
 * script, a `<` inside the theme bootstrap, a code sample in the prose that
 * merely *looks* like markup. Each case below is a way the previous regex
 * implementation silently produced a broken page (#48).
 */

import { test, expect } from '@playwright/test';
import { transformSubAppHtml, isThemeBootstrap, rewriteCssUrls, encodePath } from '../src/utils/transform.js';
import { layerSubAppCss, LAYER_ORDER, SUB_APP_LAYER } from '../src/utils/css-layers.js';

const PREFIX = 'knowledge-base';
const SLUG = 'demo';

/** Transforms a document as if it were apps/demo/{dir}/index.html. */
const run = (html, dir = '') => transformSubAppHtml(html, SLUG, dir, PREFIX);

/** Wraps body markup in a minimal document. */
const doc = (body, head = '') => `<!DOCTYPE html><html><head><title>T</title>${head}</head><body>${body}</body></html>`;

test.describe('document splitting', () => {
  test('a </body> inside a script does not truncate the page', () => {
    const { bodyHtml } = run(doc(
      '<p id="before">before</p>' +
      '<script>var end = "</body></html>";</script>' +
      '<p id="after">after</p>',
    ));
    expect(bodyHtml).toContain('id="before"');
    expect(bodyHtml, 'everything after the literal </body> was dropped').toContain('id="after"');
  });

  test('a </head> inside a comment does not truncate the head', () => {
    const { headHtml } = run(doc('<p>x</p>', '<!-- </head> --><meta name="generator" content="demo">'));
    expect(headHtml).toContain('name="generator"');
  });

  test('a document with no <body> is still split, not mistaken for a fragment', () => {
    const { headHtml, bodyHtml } = run('<title>T</title><link rel="canonical" href="/c"><p id="loose">x</p>');
    expect(headHtml).toContain('rel="canonical"');
    expect(bodyHtml).toContain('id="loose"');
  });

  test('the title is lifted and the layout duplicates are dropped', () => {
    const { title, headHtml } = run(doc('<p>x</p>', '<meta charset="utf-8"><meta name="viewport" content="width=device-width">'));
    expect(title).toBe('T');
    expect(headHtml).not.toContain('<title');
    expect(headHtml).not.toContain('charset');
    expect(headHtml).not.toContain('viewport');
  });

  test('the body class survives, minus `dark`', () => {
    expect(run('<html><body class="docs dark theme-x"><p>x</p></body></html>').bodyClass)
      .toBe('docs theme-x');
  });
});

test.describe('light-only enforcement', () => {
  const BOOTSTRAP =
    "<script>for(let i=0;i<1;i++){if(localStorage.getItem('theme')==='dark')" +
    "document.documentElement.classList.add('dark')}</script>";

  test('the theme bootstrap is stripped even when it contains a `<`', () => {
    const { bodyHtml } = run(doc(BOOTSTRAP + '<p id="keep">x</p>'));
    expect(bodyHtml, 'the bootstrap would re-add `dark` at runtime').not.toContain('localStorage');
    expect(bodyHtml).toContain('id="keep"');
  });

  test('it is stripped from the head too', () => {
    expect(run(doc('<p>x</p>', BOOTSTRAP)).headHtml).not.toContain('localStorage');
  });

  test('an unrelated localStorage script is left alone', () => {
    const script = "<script>localStorage.setItem('sidebar','open')</script>";
    expect(isThemeBootstrap("localStorage.setItem('sidebar','open')")).toBe(false);
    expect(run(doc(script)).bodyHtml).toContain('localStorage');
  });
});

test.describe('inline event handlers', () => {
  test('every on* attribute is stripped, the element and its other attributes kept', () => {
    const { bodyHtml, headHtml } = run(doc(
      `<button id="theme-toggle" aria-label="Toggle" onclick="document.body.classList.toggle('dark')">t</button>` +
      '<img src="a.png" ONERROR="x()" onload="y()">' +
      '<template><a href="#" onmouseover="z()">in template</a></template>',
      '<link rel="stylesheet" href="s.css" onload="this.media=\'all\'">',
    ));
    expect(bodyHtml + headHtml).not.toMatch(/\son[a-z]+=/i);
    expect(bodyHtml).toContain('<button id="theme-toggle" aria-label="Toggle">t</button>');
    expect(bodyHtml).toContain('src="/knowledge-base/demo/a.png"');
    expect(bodyHtml).toContain('in template');
  });

  test('a bare `on` attribute is not a handler', () => {
    const { bodyHtml } = run(doc('<div on="x" onfoo="y">d</div>'));
    expect(bodyHtml).toContain('<div on="x">d</div>');
  });

  test('onclick quoted in prose is text, not an attribute', () => {
    const { bodyHtml } = run(doc('<pre><code>&lt;button onclick="go()"&gt;</code></pre>'));
    expect(bodyHtml).toContain('onclick="go()"');
  });
});

test.describe('URL rewriting', () => {
  test('rewrites the single-URL attributes', () => {
    const { bodyHtml } = run(doc(
      '<a href="page/">a</a>' +
      '<img src="/img/logo.png">' +
      '<form action="search"><button formaction="/submit">go</button></form>' +
      '<video poster="poster.jpg"></video>' +
      '<object data="/model.svg"></object>',
    ), 'docs');
    expect(bodyHtml).toContain('href="/knowledge-base/demo/docs/page/"');
    expect(bodyHtml).toContain('src="/knowledge-base/demo/img/logo.png"');
    expect(bodyHtml).toContain('action="/knowledge-base/demo/docs/search"');
    expect(bodyHtml).toContain('formaction="/knowledge-base/demo/submit"');
    expect(bodyHtml).toContain('poster="/knowledge-base/demo/docs/poster.jpg"');
    expect(bodyHtml).toContain('data="/knowledge-base/demo/model.svg"');
  });

  test('rewrites srcset candidates, keeping their descriptors', () => {
    const { bodyHtml, headHtml } = run(doc(
      '<img src="a.png" srcset="a.png 1x, /b/a@2x.png 2x">',
      '<link rel="preload" as="image" href="/hero.png" imagesrcset="/hero.png 1x">',
    ), 'docs');
    expect(bodyHtml).toContain('srcset="/knowledge-base/demo/docs/a.png 1x, /knowledge-base/demo/b/a@2x.png 2x"');
    expect(headHtml).toContain('imagesrcset="/knowledge-base/demo/hero.png 1x"');
  });

  test('rewrites url() in inline styles and <style> blocks', () => {
    const { bodyHtml, headHtml } = run(doc(
      '<div style="background:url(/bg.png) no-repeat"></div>',
      "<style>.hero{background-image:url('img/hero.png')}</style>",
    ), 'docs');
    expect(bodyHtml).toContain('url(/knowledge-base/demo/bg.png)');
    expect(headHtml).toContain("url('/knowledge-base/demo/docs/img/hero.png')");
  });

  test('a stylesheet file resolves its URLs against its own path, never the page', () => {
    const css = rewriteCssUrls(
      '@import "base.css";\n@import url(../theme/t.css) screen;\n' +
      ".a{background:url('img/x.png')}\n.b{background:url(/root.png)}\n" +
      '.c{background:url(data:image/gif;base64,R0)}\n.d{mask:url(#m)}\n' +
      '.e{background:url(https://cdn.example.com/y.png)}\n.f{background:url(//cdn.example.com/z.png)}',
      '/knowledge-base/demo/assets/css/site.css', PREFIX, SLUG,
    );
    expect(css).toContain('@import "/knowledge-base/demo/assets/css/base.css";');
    expect(css).toContain('@import url(/knowledge-base/demo/assets/theme/t.css) screen;');
    expect(css).toContain("url('/knowledge-base/demo/assets/css/img/x.png')");
    expect(css).toContain('url(/knowledge-base/demo/root.png)');
    expect(css).toContain('url(data:image/gif;base64,R0)');
    expect(css).toContain('url(#m)');
    expect(css).toContain('url(https://cdn.example.com/y.png)');
    expect(css).toContain('url(//cdn.example.com/z.png)');
  });

  test('a URL delimiter in the page directory stays in the path, not in a fragment or query', () => {
    // Unencoded, `new URL('page/', '…/topics#faq/')` resolves against …/topics:
    // the directory name ends at the '#'.
    const { bodyHtml, headHtml } = run(doc(
      '<a href="page/">a</a><img src="../img/x.png" srcset="y.png 2x">',
      "<style>.h{background:url('bg.png')}</style>",
    ), 'docs/topics#faq');
    expect(bodyHtml).toContain('href="/knowledge-base/demo/docs/topics%23faq/page/"');
    expect(bodyHtml).toContain('src="/knowledge-base/demo/docs/img/x.png"');
    expect(bodyHtml).toContain('srcset="/knowledge-base/demo/docs/topics%23faq/y.png 2x"');
    expect(headHtml).toContain("url('/knowledge-base/demo/docs/topics%23faq/bg.png')");
    expect(run(doc('<a href="p">p</a>'), 'a?b/50%').bodyHtml).toContain('href="/knowledge-base/demo/a%3Fb/50%25/p"');
  });

  test('encodePath encodes each segment and keeps the separators', () => {
    expect(encodePath('docs/topics#faq/site.css')).toBe('docs/topics%23faq/site.css');
    expect(encodePath('a b/c?d/e%f')).toBe('a%20b/c%3Fd/e%25f');
    expect(encodePath('plain/path.css')).toBe('plain/path.css');
    // As copyAssets uses it: a stylesheet in such a directory resolves its own url()s there.
    const css = rewriteCssUrls("url('img/x.png')", `/knowledge-base/demo/${encodePath('topics#faq/site.css')}`, PREFIX, SLUG);
    expect(css).toBe("url('/knowledge-base/demo/topics%23faq/img/x.png')");
  });
});

// Inside a web fragment a sub-app stylesheet can outlive its page (reframed
// loses track of head nodes across ClientRouter swaps, web-fragments #297).
// Every sub-app stylesheet is therefore wrapped in the `kb-app` cascade layer,
// below the knowledge base's own rules, so a leaked one cannot restyle the
// masthead or the catalog. The build wraps the CSS files; this is the inline
// <style> half of the same contract.
test.describe('sub-app CSS layering', () => {
  const wrapped = (css) => {
    expect(css.startsWith(LAYER_ORDER), 'layer order must come first').toBe(true);
    expect(css).toContain(`@layer ${SUB_APP_LAYER}{`);
  };

  test('<style> blocks in the head and body are wrapped in the sub-app layer', () => {
    const { headHtml, bodyHtml } = run(doc(
      '<style>.late{color:red}</style><p>x</p>',
      "<style>.hero{background:url('img/hero.png')}</style>",
    ), 'docs');
    const head = headHtml.match(/<style>([\s\S]*?)<\/style>/)[1];
    const body = bodyHtml.match(/<style>([\s\S]*?)<\/style>/)[1];
    wrapped(head);
    wrapped(body);
    expect(head, 'url() rewriting still happens inside the wrapper').toContain("url('/knowledge-base/demo/docs/img/hero.png')");
    expect(body).toContain('.late{color:red}');
  });

  test('an empty <style> is left alone', () => {
    expect(run(doc('<p>x</p>', '<style></style>')).headHtml).toContain('<style></style>');
  });

  test('@charset is dropped and @import hoisted ahead of the layer block, itself layered', () => {
    const css = layerSubAppCss(
      '@charset "utf-8";\n@import url("a.css");\n@import "b.css" screen;\n' +
      '@import url(c.css) layer(theme) supports(display:grid);\n@import url(d.css) layer;\nh1{color:red}',
    );
    wrapped(css);
    expect(css).not.toContain('@charset');
    const block = css.indexOf(`@layer ${SUB_APP_LAYER}{`);
    for (const line of [
      `@import url("a.css") layer(${SUB_APP_LAYER});`,
      `@import "b.css" layer(${SUB_APP_LAYER}) screen;`,
      `@import url(c.css) layer(${SUB_APP_LAYER}.theme) supports(display:grid);`,
      `@import url(d.css) layer(${SUB_APP_LAYER});`,
    ]) {
      const at = css.indexOf(line);
      expect(at, `missing: ${line}`).toBeGreaterThan(-1);
      expect(at, `${line} must precede the layer block`).toBeLessThan(block);
    }
    expect(css.slice(block)).toContain('h1{color:red}');
  });

  test('an @import after a rule is invalid CSS already and is not activated by hoisting', () => {
    const css = layerSubAppCss('p{a:b}\n@import url(late.css);');
    expect(css.indexOf('@import')).toBeGreaterThan(css.indexOf(`@layer ${SUB_APP_LAYER}{`));
  });

  test("the app's own @layer rules nest inside the sub-app layer untouched", () => {
    const css = layerSubAppCss('@layer theme, base;\n@layer base{h1{x:1}}\np{a:b}');
    wrapped(css);
    expect(css).toContain('@layer theme, base;\n@layer base{h1{x:1}}');
  });

  test('wrapping is idempotent and strips a BOM', () => {
    const once = layerSubAppCss('﻿body{margin:0}');
    expect(once.charCodeAt(0)).not.toBe(0xfeff);
    expect(layerSubAppCss(once)).toBe(once);
  });

  test('rewrites URL-bearing meta content', () => {
    const { headHtml } = run(doc('<p>x</p>', '<meta property="og:image" content="/card.png"><meta name="description" content="/not-a-url">'));
    expect(headHtml).toContain('content="/knowledge-base/demo/card.png"');
    expect(headHtml).toContain('content="/not-a-url"');
  });

  test('leaves external and data URLs alone', () => {
    const { bodyHtml } = run(doc(
      '<a href="https://example.com/x">e</a>' +
      '<a href="#top">t</a>' +
      '<a href="mailto:x@y.z">m</a>' +
      '<a href="//cdn.example.com/x">p</a>' +
      '<img src="data:image/gif;base64,R0lGOD">',
    ));
    expect(bodyHtml).toContain('href="https://example.com/x"');
    expect(bodyHtml).toContain('href="/knowledge-base/demo/#top"');
    expect(bodyHtml).toContain('href="mailto:x@y.z"');
    expect(bodyHtml).toContain('href="//cdn.example.com/x"');
    expect(bodyHtml).toContain('src="data:image/gif;base64,R0lGOD"');
  });

  test('heading links use the published page route without rewriting SVG fragment references', () => {
    const html = doc('<a href="#section%20one">section</a><svg><use href="#icon"></use></svg>');
    expect(run(html, 'docs/deep').bodyHtml).toContain('href="/knowledge-base/demo/docs/deep/#section%20one"');
    const { bodyHtml } = transformSubAppHtml(html, SLUG, 'nested', PREFIX, 'demo');
    expect(bodyHtml).toContain('href="/knowledge-base/demo/#section%20one"');
    expect(bodyHtml).toContain('<use href="#icon">');
  });

  test('a route with a URL delimiter keeps heading links on the page, not in a fragment', () => {
    const html = doc('<a href="#section">section</a>');
    const { bodyHtml } = transformSubAppHtml(html, SLUG, 'topics#faq', PREFIX, 'demo/topics#faq');
    expect(bodyHtml).toContain('href="/knowledge-base/demo/topics%23faq/#section"');
  });

  test('does not rewrite markup quoted in prose or comments', () => {
    const { bodyHtml } = run(doc(
      '<pre><code>&lt;a href="/docs/api"&gt;API&lt;/a&gt;</code></pre>' +
      '<!-- <a href="/docs/api">API</a> -->',
    ));
    expect(bodyHtml, 'a code sample is text, not a link').not.toContain('/knowledge-base/demo/docs/api');
    expect(bodyHtml).toContain('href="/docs/api"');
  });

  test('removes <base>, which would re-resolve every rewritten URL', () => {
    const { headHtml } = run(doc('<p>x</p>', '<base href="/some/root/">'));
    expect(headHtml).not.toContain('<base');
  });

  test('stamps stylesheet links so ClientRouter keeps them across transitions', () => {
    const { headHtml } = run(doc('<p>x</p>', '<link rel="stylesheet" href="style.css">'), 'docs');
    expect(headHtml).toContain('href="/knowledge-base/demo/docs/style.css"');
    expect(headHtml).toContain('data-astro-transition-persist="css-knowledge-base-demo-docs-style-css"');
  });
});
