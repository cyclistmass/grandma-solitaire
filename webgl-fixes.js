"use strict";
// Two fixes for the game's WebGL contexts, loaded before the game makes one (Compose draws the cards with Skia through
// skiko, over WebGL 2). Each context is fixed once, when the page first asks for it.
//
// (Safari's blank page itself was a different bug: the Skiko bridge, fixed in shared/build.gradle.kts.)
//
// 1. A program the game still uses, unbound by a dead Skia context. Compose 1.12.2 calls SkiaLayer.attachTo(canvas)
//    on every canvas resize, and skiko 0.150.2's attachTo makes a new Skia context (DirectContext) over the same WebGL
//    context without closing the old one (upstream CMP-8615, fixed in skiko 0.152). The garbage collector closes the
//    old one later; its teardown calls useProgram(null) on the shared WebGL context, and the live Skia context, which
//    still believes its program is bound, then draws with none: WebKit logs "glDrawElements: Vertex shader input type
//    does not match" and text goes missing from that frame. useProgram(null) is the teardown's only call that changes
//    state the live context relies on, so the game's contexts ignore it. A program left bound changes no drawing (each
//    draw binds its own program first). Drop this part once Compose ships skiko 0.152 or newer.
//
// 2. The GPU name. Skia asks WebGL for the unmasked GPU name (UNMASKED_VENDOR/RENDERER) when it sets up, and skiko lists
//    WEBGL_debug_renderer_info among the extensions it may use but never turns it on, so Safari logged "WebGL:
//    INVALID_ENUM: getParameter: invalid parameter name, WEBGL_debug_renderer_info not enabled" and Skia could not tell
//    the GPU. The extension is turned on only where WebGL masks the GPU (RENDERER says "WebKit WebGL": Safari, Chrome);
//    Firefox already names it and calls the extension deprecated, so it is left as it was.
//
// 3. A lost picture. A browser may drop a page's WebGL context (memory pressure, a phone waking the tab after a long
//    sleep, a GPU reset); Skia cannot get it back, so the page would sit blank or frozen for good. On the first loss the
//    page reloads itself (her games are saved as she plays). If it is lost again within a minute, no reload loop: a
//    card says so in plain words, with a big Reload button. The loss event does not leave the game's shadow root, so
//    the listener goes on each canvas when it asks for its context.
//
// Nothing here reaches outside the page: it only wraps the browser's own canvas.getContext.
(() => {
  const LOST_KEY = "grandma.pictureLostAt";
  const words = {
    ENGLISH: ["The picture was lost.", "Tap Reload to bring the cards back.", "Reload"],
    ITALIAN: ["L'immagine è andata persa.", "Tocca Ricarica per riavere le carte.", "Ricarica"],
    FRENCH: ["L'image a été perdue.", "Touchez Recharger pour retrouver les cartes.", "Recharger"],
    GERMAN: ["Das Bild ist verloren gegangen.", "Tippen Sie auf Neu laden, um die Karten zurückzuholen.", "Neu laden"],
    PORTUGUESE: ["A imagem se perdeu.", "Toque em Recarregar para trazer as cartas de volta.", "Recarregar"],
  };
  const byCode = { en: "ENGLISH", it: "ITALIAN", fr: "FRENCH", de: "GERMAN", pt: "PORTUGUESE" };
  function language() {
    let chosen = null;
    try { chosen = localStorage.getItem("grandma.language"); } catch (e) {}
    return words[chosen] ? chosen : byCode[((navigator.language || "en").slice(0, 2)).toLowerCase()] || "ENGLISH";
  }
  function showCard() {
    if (document.getElementById("picture-lost")) return;
    const w = words[language()];
    const card = document.createElement("div");
    card.id = "picture-lost";
    card.setAttribute("role", "alertdialog");
    card.style.cssText = "position:fixed;inset:0;z-index:10;display:flex;flex-direction:column;align-items:center;" +
      "justify-content:center;padding:24px;box-sizing:border-box;background:#1E6B3A;color:#fff;" +
      "font:26px sans-serif;line-height:1.4;text-align:center";
    const p1 = document.createElement("p"); p1.textContent = w[0];
    const p2 = document.createElement("p"); p2.textContent = w[1];
    const b = document.createElement("button");
    b.textContent = w[2];
    b.style.cssText = "font:bold 28px sans-serif;min-width:200px;min-height:72px;padding:12px 32px;margin-top:12px;" +
      "border-radius:16px;border:3px solid #111;background:#FFFDF5;color:#111;cursor:pointer";
    b.addEventListener("click", () => location.reload());
    card.append(p1, p2, b);
    document.body.appendChild(card);
  }
  function onLost() {
    let last = 0, stored = false;
    try { last = Number(sessionStorage.getItem(LOST_KEY)) || 0; sessionStorage.setItem(LOST_KEY, String(Date.now())); stored = true; } catch (e) {}
    // Without a place to note the loss, a reload could loop: show the card instead.
    if (stored && Date.now() - last > 60000) location.reload(); else showCard();
  }
  const proto = globalThis.HTMLCanvasElement && HTMLCanvasElement.prototype;
  if (!proto || typeof proto.getContext !== "function") return;
  const getContext = proto.getContext;
  const watched = new WeakSet();
  proto.getContext = Object.assign(function (type, ...rest) {
    const ctx = getContext.call(this, type, ...rest);
    if (ctx && (type === "webgl" || type === "webgl2" || type === "experimental-webgl") && !watched.has(this)) {
      watched.add(this);
      this.addEventListener("webglcontextlost", onLost);
    }
    return ctx;
  }, { grandmaPictureLost: true });
})();
(() => {
  const proto = globalThis.HTMLCanvasElement && HTMLCanvasElement.prototype;
  if (!proto || typeof proto.getContext !== "function" || proto.getContext.grandmaWebglFixes) return;
  const getContext = proto.getContext;
  const done = new WeakSet();
  const wrapped = function (type, ...rest) {
    const ctx = getContext.call(this, type, ...rest);
    if (ctx && (type === "webgl" || type === "webgl2" || type === "experimental-webgl") && !done.has(ctx)) {
      done.add(ctx);
      try {
        if (ctx.getParameter(ctx.RENDERER) === "WebKit WebGL" &&
            (ctx.getSupportedExtensions() || []).includes("WEBGL_debug_renderer_info")) ctx.getExtension("WEBGL_debug_renderer_info");
      } catch (e) {}
      const useProgram = ctx.useProgram;
      if (typeof useProgram === "function") {
        ctx.useProgram = function (program) { if (program != null) useProgram.call(this, program); };
        // Emscripten notes the bound program on the context itself (currentProgram, which its uniform calls read) right
        // after useProgram: the dead context's note must not replace the live one either.
        let current;
        Object.defineProperty(ctx, "currentProgram", {
          configurable: true, enumerable: true,
          get() { return current; },
          set(program) { if (program != null) current = program; },
        });
      }
    }
    return ctx;
  };
  wrapped.grandmaWebglFixes = true;
  proto.getContext = wrapped;
})();
