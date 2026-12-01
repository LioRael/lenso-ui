// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted from Glisse's ScrollEdges. Each stage samples the original content.
const svgNamespace = "http://www.w3.org/2000/svg";
const stages = [
  [0.15, 1],
  [0.34, 0.8],
  [0.6, 0.6],
  [1, 0.4],
] as const;
const ramps = new Map<string, string>();
let nextFilter = 0;

function ramp(document: Document, end: number, bottom: boolean) {
  const key = `${end}-${bottom}`;
  const cached = ramps.get(key);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createLinearGradient(0, bottom ? 64 : 0, 0, bottom ? 0 : 64);
  gradient.addColorStop(Math.max(0, end - 0.4), "#000");
  gradient.addColorStop(end, "transparent");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1, 64);
  const url = canvas.toDataURL();
  ramps.set(key, url);
  return url;
}

export function createScrollBarFilter(body: HTMLElement) {
  const document = body.ownerDocument;
  const id = `lenso-scroll-bars-${++nextFilter}`;
  const svg = (tag: string, attrs: Record<string, string | number>) => {
    const node = document.createElementNS(svgNamespace, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
    return node;
  };
  const resource = svg("svg", { width: 0, height: 0, "aria-hidden": "true" });
  resource.style.position = "absolute";
  resource.style.pointerEvents = "none";
  const filter = svg("filter", {
    id,
    x: 0,
    y: 0,
    width: "100%",
    height: "100%",
    "color-interpolation-filters": "sRGB",
  });
  resource.append(filter);
  body.before(resource);
  body.style.setProperty("--bar-filter", `url(#${id})`);
  function band(prefix: "top" | "bottom", input: string) {
    const boxed: SVGElement[] = [];
    const blurs: SVGElement[] = [];
    const part = (kind: string, attrs: Record<string, string | number>) => {
      const node = svg(kind, { x: 0, width: "100%", ...attrs });
      boxed.push(node);
      filter.append(node);
      return node;
    };
    let mix = "SourceGraphic";
    stages.forEach(([, end], index) => {
      const name = prefix + index;
      part("feImage", {
        href: ramp(document, end, prefix === "bottom"),
        preserveAspectRatio: "none",
        result: name + "mask",
      });
      blurs.push(part("feGaussianBlur", { in: "SourceGraphic", result: name + "blur" }));
      part("feComposite", {
        in: name + "blur",
        in2: name + "mask",
        operator: "in",
        result: name + "soft",
      });
      part("feComposite", { in: mix, in2: name + "mask", operator: "out", result: name + "rest" });
      part("feComposite", {
        in: name + "soft",
        in2: name + "rest",
        operator: "arithmetic",
        k2: 1,
        k3: 1,
        result: name,
      });
      mix = name;
    });
    part("feFlood", { result: prefix + "band" });
    filter.append(
      svg("feComposite", {
        in: input,
        in2: prefix + "band",
        operator: "out",
        result: prefix + "outside",
      }),
      svg("feComposite", {
        in: mix,
        in2: prefix + "outside",
        operator: "arithmetic",
        k2: 1,
        k3: 1,
        result: prefix + "done",
      }),
    );
    let lastDepth = -1,
      lastY = -1;
    return (depth: number, y: number) => {
      if (depth !== lastDepth) {
        for (const node of boxed) node.setAttribute("height", String(depth));
        blurs.forEach((node, i) =>
          node.setAttribute("stdDeviation", String(Math.min(12, depth * 0.25) * stages[i]![0])),
        );
        lastDepth = depth;
      }
      if (y !== lastY) {
        for (const node of boxed) node.setAttribute("y", String(y));
        lastY = y;
      }
    };
  }
  let fitTop: ReturnType<typeof band> | undefined, fitBottom: ReturnType<typeof band> | undefined;
  return {
    fit(top: number, bottom: number, height: number) {
      if (Boolean(top) !== Boolean(fitTop) || Boolean(bottom) !== Boolean(fitBottom)) {
        filter.replaceChildren();
        fitTop = top ? band("top", "SourceGraphic") : undefined;
        fitBottom = bottom ? band("bottom", top ? "topdone" : "SourceGraphic") : undefined;
      }
      fitTop?.(top, 0);
      fitBottom?.(bottom, height - bottom);
    },
    dispose() {
      body.style.removeProperty("--bar-filter");
      resource.remove();
    },
  };
}
