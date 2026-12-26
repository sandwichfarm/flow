---
title: A local processing protocol
layout: page
sidebar: false
description: Send bounded work to an HTML or WebAssembly processor. Use the same host clock, profiles and conformance tests.
---

<main class="flow-home">
  <section class="opening" aria-labelledby="main-title">
    <div class="lead">
      <p class="eyebrow"><span class="stamp">FLOW 1.0</span> Experimental protocol</p>
      <h1 id="main-title">One clock.<br>Two ways <br>to run<span>.</span></h1>
      <p class="summary">FLOW lets an application send a block of work to a local processor and check the result. Write one HTML file or compile a WebAssembly module.</p>
      <div class="actions">
        <a class="primary" href="/lab/" target="_self" rel="external">Run an example <span aria-hidden="true">↗</span></a>
        <a href="/guide/">Read the guide <span aria-hidden="true">→</span></a>
      </div>
    </div>
    <div class="scope-board">
      <fieldset>
        <legend>Compare one result</legend>
        <div class="choose">
          <label><input type="radio" name="projection" checked>Iframe</label>
          <label><input type="radio" name="projection" id="wasm-choice">WebAssembly</label>
        </div>
      </fieldset>
      <figure>
        <div class="scope-head"><span>512 stereo frames</span><span>48 kHz</span></div>
        <svg viewBox="0 0 472 160" aria-hidden="true" focusable="false">
          <path class="grid-lines" d="M1 1H471V159H1ZM1 40H471M1 80H471M1 120H471M59 1V159M118 1V159M177 1V159M236 1V159M295 1V159M354 1V159M413 1V159"></path>
          <path class="ticks" d="M0 80H472M0 7V0H7M465 0H472V7M0 153V160H7M465 160H472V153"></path>
          <path class="trace" d="M0 80H13L18 76L22 87L26 61L31 104L36 42L41 136L46 16L51 125L56 52L61 104L66 74L71 88L76 69L81 79L86 71L91 98L96 42L101 131L106 28L111 124L116 53L121 102L126 74L131 84L136 76L141 83L146 77L151 80H163L168 71L173 95L178 60L183 103L188 52L193 112L198 53L203 105L208 60L213 89L218 75L223 80L228 78L233 91L238 62L243 116L248 22L253 144L258 13L263 133L268 37L273 110L278 59L283 98L288 69L293 89L298 73L303 83L308 77L313 89L318 53L323 103L328 38L333 119L338 51L343 104L348 59L353 92L358 70L363 84L368 80H377L382 75L387 93L392 61L397 114L402 36L407 131L412 32L417 110L422 55L427 100L432 65L437 90L442 72L447 85L452 77L457 80H472"></path>
        </svg>
        <figcaption class="scope-head"><span>0</span><span>256</span><span>512 ticks</span></figcaption>
      </figure>
      <div class="result-detail">
        <div class="framed"><strong>4,096 <small>bytes</small></strong><p>The native message transfers one sample buffer. Timing and request fields travel alongside it.</p><a href="/spec/wire.html#native-work-and-result">Read the port format →</a></div>
        <div class="compiled"><strong>4,096 <small>bytes</small></strong><p>The Work call returns raw stereo samples. The host tracks the request outside guest memory.</p><a href="/spec/wasm.html">Read the Wasm ABI →</a></div>
      </div>
    </div>
  </section>
  <section class="paths" aria-labelledby="paths-title">
    <h2 class="eyebrow" id="paths-title">Find your starting point</h2>
    <div class="path-grid">
      <a href="/guide/author.html"><span>01 / Authors</span><h3>Make a processor</h3><p>Paste a gain effect, move a control and listen. Then build a Rust guest.</p><b aria-hidden="true">↗</b></a>
      <a href="/guide/host.html"><span>02 / Applications</span><h3>Build a host</h3><p>Open a private session, send one interval and validate its answer.</p><b aria-hidden="true">↗</b></a>
      <a href="/spec/"><span>03 / Implementers</span><h3>Read the spec</h3><p>Trace individual bytes, handle faults and test another projection.</p><b aria-hidden="true">↗</b></a>
      <a href="/agents/"><span>04 / Agents</span><h3>Get the files</h3><p>Use plain Markdown, API declarations, schemas and binary fixtures.</p><b aria-hidden="true">↗</b></a>
    </div>
  </section>
  <section class="worked" aria-labelledby="worked-heading">
    <div>
      <p class="eyebrow">Worked example / byte histogram</p>
      <h2 id="worked-heading">Four bytes go in.<br>Count every value.</h2>
      <p>Two occurrences of 7 give bin 7 a value of 2. A host can check all 256 bins from either processor with one shared fixture.</p>
      <a href="/guide/histogram.html">Compare the implementations →</a>
    </div>
    <figure class="bin-chart">
      <figcaption>Input <code>00 07 07 ff</code></figcaption>
      <div><code>0</code><span></span><i>1</i></div>
      <div><code>7</code><span></span><i>2</i></div>
      <div><code>255</code><span></span><i>1</i></div>
      <p>All other bins are zero.</p>
    </figure>
  </section>
</main>
