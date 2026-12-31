// Lays out one piece of model text for ui/RichText.kt. The page sets SOURCE (the text), FALLBACK (each formula in
// plain Unicode, in order) and PAGE (which load this is). Text only ever goes in through textContent, and formulas
// through KaTeX's own DOM nodes, the same rules as `rich` in the web app.
(() => {
  const out = document.getElementById("text");
  const plain = (t) => t.replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "$1").replace(/`([^`\n]+)`/g, "$1");
  const MATH = /\\\((.+?)\\\)|\\\[([\s\S]+?)\\\]/g;
  /** A display formula is shrunk to fit the line, but not below this. */
  const FLOOR = 0.7;
  /** How far a formula on its own is shrunk to stay on one line, before it wraps instead. */
  const ONE_LINE = 0.8;
  /** Nothing is ever made smaller than this, whatever its width. */
  const SMALLEST = 0.45;

  const typeset = (tex, span, display) => {
    try {
      katex.render(tex, span, { output: "html", displayMode: display, throwOnError: true, strict: "ignore", trust: false, maxSize: 20, maxExpand: 200 });
      return true;
    } catch {
      return false;
    }
  };

  // A full stop or comma straight after a formula must stay on the formula's line, and a line can break after any
  // KaTeX piece. So the punctuation goes inside the formula's last piece, in the text's own font.
  const after = (text) => {
    const formula = formulas[formulas.length - 1];
    const base = formula && formula.set && !formula.display ? formula.span.querySelector(".katex-html > .katex-base:last-child") : null;
    const marks = base ? text.match(/^[.,;:!?)\]]+/)?.[0] : null;
    if (!marks) return text;
    const tail = document.createElement("span");
    const body = getComputedStyle(document.body);
    tail.style.font = body.font;
    tail.style.letterSpacing = body.letterSpacing;
    tail.textContent = marks;
    base.append(tail);
    return text.slice(marks.length);
  };

  const formulas = [];
  let last = 0;
  for (const m of SOURCE.matchAll(MATH)) {
    if (m.index > last) out.append(after(plain(SOURCE.slice(last, m.index))));
    const display = m[2] != null;
    const tex = m[1] ?? m[2];
    const span = document.createElement("span");
    span.className = display ? "math math-display" : "math";
    if (display && !SOURCE.slice(0, m.index).trim()) span.classList.add("first");
    if (display && !SOURCE.slice(m.index + m[0].length).trim()) span.classList.add("last");
    // A formula KaTeX can't read is shown in plain Unicode, never as source.
    const set = typeset(tex, span, display);
    if (!set) span.textContent = FALLBACK[formulas.length] ?? "";
    formulas.push({ span, tex, display, set, wrapped: false });
    out.append(span);
    last = m.index + m[0].length;
  }
  if (last < SOURCE.length) out.append(after(plain(SOURCE.slice(last))));
  /** An option that is one formula and nothing else. */
  const alone = formulas.length === 1 && !formulas[0].display && !SOURCE.replace(MATH, "").trim();

  // KaTeX lays a formula out as a row of pieces, and a line can only break between them, at a top-level operator.
  const pieces = (span) => [...span.querySelectorAll(".katex-html > .katex-base")].map((base) => base.getBoundingClientRect().width);
  const scale = (span, by) => { span.style.fontSize = by >= 1 ? "" : `${Math.floor(by * 1000) / 10}%`; };

  let fitted = 0;
  const fit = () => {
    const width = out.clientWidth;
    if (!width) return;
    fitted = width;
    for (const f of formulas) {
      if (!f.set) continue;
      scale(f.span, 1);
      if (f.wrapped) {
        f.wrapped = false;
        f.span.classList.remove("wrapped");
        typeset(f.tex, f.span, true);
      }
      if (alone) {
        // On its own a formula has the room for full-size fractions and sums, as long as it still fits on one line.
        // (\displaystyle makes it one piece, so a long one keeps the inline form, which can wrap.)
        typeset(`\\displaystyle ${f.tex}`, f.span, false);
        if (Math.max(0, ...pieces(f.span)) > width) typeset(f.tex, f.span, false);
        // A little too long for one line: slightly smaller reads better than a break after "=".
        const whole = pieces(f.span).reduce((sum, piece) => sum + piece, 0) + 1;
        if (whole > width && whole * ONE_LINE <= width) { scale(f.span, width / whole); continue; }
      }
      if (f.display) {
        // Centred on one line, shrunk to fit down to the floor.
        const whole = pieces(f.span).reduce((sum, piece) => sum + piece, 0);
        if (whole <= width) continue;
        if (whole * FLOOR <= width) { scale(f.span, width / whole); continue; }
        // Still too wide: the same formula, at full size, on as many centred lines as it needs. It is set as an inline
        // formula, since KaTeX only breaks those. (\displaystyle in front would make it one piece again.)
        f.wrapped = typeset(f.tex, f.span, false);
        if (f.wrapped) f.span.classList.add("wrapped"); else typeset(f.tex, f.span, true);
      }
      // A piece that can't break and is wider than the line (a wide matrix, a long fraction) is shrunk until it fits.
      // The web view takes no touches, so there is no scrolling sideways, and nothing may be cut off.
      const widest = Math.max(0, ...pieces(f.span));
      if (widest > width) scale(f.span, Math.max(SMALLEST, width / widest));
    }
    report();
  };

  const report = () => {
    // Tall formulas grow their line, but check their boxes too, so a fraction or a matrix is never clipped.
    const top = out.getBoundingClientRect().top;
    let bottom = out.getBoundingClientRect().bottom;
    for (const box of out.querySelectorAll(".katex-html")) bottom = Math.max(bottom, box.getBoundingClientRect().bottom);
    Android.size(PAGE, Math.ceil(bottom - top));
  };

  window.setColour = (colour) => { document.body.style.color = colour; };
  setColour(Android.colour());

  // The first layout asks for the fonts, and the size is only reported once they are in.
  out.getBoundingClientRect();
  document.fonts.ready.then(() => {
    fit();
    addEventListener("resize", () => { if (out.clientWidth !== fitted) fit(); });
    document.fonts.addEventListener("loadingdone", fit);
  });
})();
