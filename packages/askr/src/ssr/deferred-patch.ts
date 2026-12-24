/**
 * The wire format of a streamed `Resolve` boundary.
 *
 * The shell holds the pending content between two comments, `askr:<id>` and
 * `/askr:<id>`. A patch is a `<template>` followed by a script that moves the
 * template's content between them. `<id>` starts with a token made for the one
 * response, so markup written by anyone else cannot pass for a boundary.
 */

import type { DeferredBoundarySite } from '../common/render-context';

/** 96 random bits. Never the CSP nonce: comments can be read where it is hidden. */
export function createBoundaryToken(): string {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error(
      '[Askr] Streaming a pending Resolve needs Web Crypto ' +
        '(globalThis.crypto.getRandomValues), which this runtime does not provide.'
    );
  }
  return btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12)))
  );
}

/**
 * The comment the server writes before a row or column that is directly in a
 * `table` and follows a boundary there. It says the `tbody` or `colgroup` after
 * it is one the parser made, which the document alone cannot tell from one the application wrote.
 */
export function tableRowsMarker(token: string): string {
  return `<!--askr:${token}:rows-->`;
}

/** A string literal that cannot end the inline script it is written in. */
function scriptString(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** The name the response's apply function has on `self` while it streams. */
function applyName(token: string): string {
  return scriptString(`askr:${token}`);
}

/**
 * Defines the response's apply function, then removes itself.
 *
 * It indexes the document's comments once, templates' content included, and each
 * patch's own comments as they are inserted, so the cost follows the patches, not the page. Siblings
 * are removed one by one, since a `Range` offset costs a scan of the parent;
 * a range is used only for markers the parser left in different parents, around
 * pending content it wrapped in a `tbody` or `colgroup`, and is then moved to
 * the template's inert document, or every later mutation would update it. That
 * element is then marked as the parser's.
 *
 * A patch inserts where its boundary is. Content that would close a section or
 * `colgroup` goes beside it at once when that keeps its order, since moving it
 * later reloads frames and reconnects custom elements: before one the parser
 * made around pending content, or after one the boundary ends. Elsewhere it is
 * inserted even if the parser would have closed that element first. After the last patch, each table with a boundary is
 * arranged as the parser arranges the settled page: what a section or
 * `colgroup` cannot hold moves out of it, with all that follows; consecutive
 * rows, and the bodies the parser made itself (see `tableRowsMarker`), share
 * one `tbody`; columns likewise share a `colgroup`. Moving the focused element
 * blurs it, so focus and an editable selection are put back.
 *
 * A table hydration has taken over must not be regrouped under the renderer.
 * `hydrateSPA` first calls `group` for the tables under its root, and each
 * recorded table also holds a comment that hydration removes: without it, the
 * table is left as it is.
 *
 * `applyDeferredStreamPatches` does the same for patches this never ran for.
 */
function applyDefinition(token: string): string {
  return `(function(){var m=new Map,T=new Map,E=/^(caption|col|colgroup|t(body|head|foot))$/,g,r;function x(p){var w=document.createTreeWalker(p,128),n;while(n=w.nextNode())m.has(n.data)||m.set(n.data,n);p.querySelectorAll('template').forEach(function(t){t.content&&x(t.content)})}function I(n){return n.isConnected||n.getRootNode().nodeType===11}function y(M,t){if(M.parentNode!==t)return;M.remove();var e=document.activeElement,S=getSelection(),A=[S.anchorNode,S.anchorOffset,S.focusNode,S.focusOffset],c,k,n=t.firstChild,v,h,w,o;for(;n;n=v){if(n.nodeType!==1){v=n.nextSibling;if(n.data===${scriptString(`askr:${token}:rows`)}){k=1;n.remove()}else c&&c.append(n);continue}h=n.localName;if(/^(t(body|head|foot)|colgroup)$/.test(h)){o=h==='colgroup'?/^(?!(col|template)$)/:E;for(w=n.firstElementChild;w&&!o.test(w.localName);)w=w.nextElementSibling;if(w)do n.after(o=n.lastChild);while(o!==w)}v=n.nextSibling;w=h==='tr'?'tbody':h==='col'&&'colgroup';if(w){c&&c.localName===w||n.before(c=document.createElement(w));c.append(n)}else if(k&&(h==='tbody'||h==='colgroup')){if(!n.firstElementChild){v=n.firstChild||v;while(n.firstChild)n.before(n.firstChild);n.remove()}else if(c&&c.localName===h){while(n.firstChild)c.append(n.firstChild);n.remove()}else c=n}else if(c&&(h==='template'||c.localName==='tbody'&&(h==='script'||h==='style')))c.append(n);else c=0;k=0}if(e&&e!==document.activeElement){e.focus({preventScroll:true});e.isContentEditable&&A[0]&&S.setBaseAndExtent.apply(S,A)}}x(document);(self[${applyName(token)}]=function(l){var s=document.currentScript,t=s.previousElementSibling,i=t&&t.getAttribute('data-askr-deferred-patch');s.remove();if(i){var c=t.previousElementSibling;if(c&&c.hasAttribute('data-askr-deferred-style')){r=r||document.querySelector('style[data-askr-style-registry="true"]:not([data-askr-deferred-style])');if(r){r.append(c.textContent);c.remove()}else c.removeAttribute('data-askr-deferred-style')}var a=m.get('askr:'+i),z=m.get('/askr:'+i);if(a&&z&&I(a)&&I(z)){var p=t.content.cloneNode(true),d=t.getAttribute('data-askr-deferred-wrap');if(d){var o=p.firstChild,e=d>1?o.firstChild:o;while(e.firstChild)o.before(e.firstChild);o.remove()}x(p);var q=a.parentNode,n=null,h,f=p.firstElementChild,v;if(q.localName!=='table')q=q.parentNode||q;if(q.localName==='table'&&!T.has(q)){h=document.createComment(${scriptString(`askr:${token}:group`)});q.append(h);T.set(q,h)}for(;f&&/^(template|script|style)$/.test(f.localName);)f=f.nextElementSibling;h=z.parentNode;d=h.localName;v=f&&(d==='colgroup'?f.localName!=='col':/^t(body|head|foot)$/.test(d)&&E.test(f.localName));if(a.parentNode===h)while(a.nextSibling!==z)a.nextSibling.remove();else{g=g||new Range;g.setStartAfter(a);g.setEndBefore(z);g.deleteContents();g.setStart(t.content,0);if(d==='tbody'||d==='colgroup')n=document.createComment(${scriptString(`askr:${token}:rows`)})}v&&n?h.before(p):v&&!z.nextSibling?h.after(p):z.before(p);n&&h.before(n);a.remove();z.remove()}t.remove()}l&&T.forEach(y)}).group=function(o){T.forEach(function(M,t){o.contains(t)&&(y(M,t),T.delete(t))})};document.currentScript.remove()})()`;
}

/**
 * A patch is parsed in a `<template>`, which reads table rows and options as
 * such but knows nothing of SVG or MathML, so foreign content is written inside
 * the elements (`depth` of them) that the apply step unwraps.
 */
function patchWrapper(
  namespace: DeferredBoundarySite['namespace'] | undefined
): { open: string; close: string; depth: 1 | 2 } | undefined {
  if (namespace === 'svg' || namespace === 'math') {
    return { open: `<${namespace}>`, close: `</${namespace}>`, depth: 1 };
  }
  if (namespace === 'math-annotation') {
    return {
      open: '<math><annotation-xml>',
      close: '</annotation-xml></math>',
      depth: 2,
    };
  }
  return undefined;
}

export interface DeferredPatch {
  token: string;
  id: string;
  namespace: DeferredBoundarySite['namespace'] | undefined;
  html: string;
  /** Already-escaped `<style>` carrier, or an empty string. */
  styles: string;
  /** Already-escaped ` nonce="..."` attribute, or an empty string. */
  nonce: string;
  /** Whether this is the response's first patch, which defines the function. */
  first: boolean;
  /** Whether no patch follows, so the function can be dropped. */
  last: boolean;
}

/** One boundary's chunk of the stream. */
export function deferredPatchChunk(patch: DeferredPatch): string {
  const { token, id, html, nonce } = patch;
  const wrapper = patchWrapper(patch.namespace);
  const name = applyName(token);
  const definition = patch.first
    ? `<script${nonce} data-askr-deferred-apply="${token}">${applyDefinition(token)}</script>`
    : '';
  const template = `<template data-askr-deferred-patch="${id}"${
    wrapper ? ` data-askr-deferred-wrap="${wrapper.depth}"` : ''
  }>${wrapper ? wrapper.open + html + wrapper.close : html}</template>`;
  const call = `<script${nonce} data-askr-deferred-apply="${id}">self[${name}](${
    patch.last ? `1);delete self[${name}]` : ')'
  }</script>`;
  return definition + patch.styles + template + call;
}
