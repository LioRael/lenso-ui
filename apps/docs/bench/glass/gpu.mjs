// Separate diagnostic run. Sum page-context commands by callback interval.
// This misses workers, Canvas2D and compositor work. Timer queries themselves
// perturb batching. Never enable in the presentation trace.
export function gpuProbe() {
  const proto = window.WebGL2RenderingContext?.prototype;
  if (!proto) return;
  const contexts = new Map();
  window.startGpu = () => {
    window.gpuActive = true;
  };
  window.endGpu = async () => {
    window.gpuActive = false;
    const rows = [],
      stats = [];
    for (const [gl, state] of contexts) {
      const { ext, queries } = state;
      if (!ext || !queries.length) continue;
      let invalid = false;
      for (let i = 0; i < 30; i++) {
        if (gl.isContextLost() || gl.getParameter(ext.GPU_DISJOINT_EXT)) {
          invalid = true;
          break;
        }
        if (gl.getQueryParameter(queries.at(-1).q, gl.QUERY_RESULT_AVAILABLE)) break;
        await new Promise(requestAnimationFrame);
      }
      let ready = 0;
      for (const { q, t, key } of queries) {
        if (!invalid && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
          rows.push([t, key, gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6]);
          ready++;
        }
        gl.deleteQuery(q);
      }
      stats.push([queries.length, ready, invalid]);
      queries.length = 0;
    }
    return { rows, stats };
  };
  for (const key of [
    "drawArrays",
    "drawElements",
    "drawArraysInstanced",
    "texImage2D",
    "texSubImage2D",
    "blitFramebuffer",
    "generateMipmap",
    "copyTexSubImage2D",
  ]) {
    const method = proto[key];
    proto[key] = function (...args) {
      if (!window.gpuActive) return method.apply(this, args);
      let state = contexts.get(this);
      if (!state) {
        const ext = this.getExtension("EXT_disjoint_timer_query_webgl2");
        state = { ext, queries: [] };
        contexts.set(this, state);
        if (ext) this.getParameter(ext.GPU_DISJOINT_EXT);
      }
      if (!state.ext || state.queries.length > 8000) return method.apply(this, args);
      const q = this.createQuery();
      if (!q) return method.apply(this, args);
      const target = state.ext.TIME_ELAPSED_EXT;
      state.queries.push({ t: performance.now(), key, q });
      this.beginQuery(target, q);
      try {
        return method.apply(this, args);
      } finally {
        this.endQuery(target);
      }
    };
  }
}
