import { outlineURL, fusionPath } from "./fusion-geometry.js";
import {
  invalidateGroupRim,
  paintGroupRim,
  pendingGroupRim,
  releaseGroupRim,
} from "./live-rim-gpu.js";
import { fusionSample, sceneFusions } from "./scene-fusion.js";
import { setFused, layerOwner, watchAutomaticBackdrop } from "./automatic-backdrop.js";
import {
  attachBackdropTexture,
  watchBackdropMarks,
  copyBackdrop,
  findBackdrop,
} from "./backdrop.js";
import { lightLabel, lightStrength } from "./press-highlight.js";
import { paintFusionContourPixels } from "./fusion-contour-pixels.js";
import { createFusionContourRenderer } from "./fusion-contour-renderer.js";
import { paintFusionContour } from "./fusion-contour.js";
import { materialBackdropTone, paintMaterialBackdrop } from "./backdrop-paints.js";
import {
  createGeometryLens,
  createMaterialLens,
  readLens,
  refractsBackdrop,
  type Shape,
} from "./refraction.js";
import { dualAxes, fusionGeometry, fusionOutline, planePoint } from "./fusion-geometry.js";
import { createFusionMask } from "./fusion-mask.js";
import { createFusionShadow } from "./fusion-shadow.js";
import { createFusionFieldRenderer } from "./fusion-field-renderer.js";
import { fusionMasks, type FusionShape } from "./fusion.js";
import * as stylex from "@stylexjs/stylex";
import { glassContainerStyles } from "@lenso/tokens/glass-container";

type GeometryLens = Awaited<ReturnType<typeof createGeometryLens>>;
interface Plane {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Frame extends Plane {
  shapes: FusionShape[];
  spacing: number;
  members: HTMLElement[];
  outline: string;
  revision: number;
  grouped: boolean;
  settings: ReturnType<typeof readLens>[];
}

function groupMaterial(shape: Shape): Shape {
  if (
    shape.materialTint ||
    (shape.materialProfile && !["small", "clear"].includes(shape.materialProfile))
  )
    return shape;
  return {
    ...shape,
    materialSize: shape.appleMode === "light" ? (shape.materialSize ?? 0) : 1,
    materialSurface: "group",
  };
}

/** Compatible islands can stay on one material plane before their outlines meet. */
export function sharesFusionMaterial(
  surface: HTMLElement,
  members: HTMLElement[],
  settings = members.map((member) => readLens(member)),
) {
  if (getComputedStyle(surface).getPropertyValue("--lg-material").trim() !== "apple") return false;
  const baseline = settings.find(Boolean);
  if (
    !baseline ||
    baseline.shape.zoom !== 1 ||
    getComputedStyle(surface).getPropertyValue("--lenso-glass-container-tint").trim()
  )
    return false;
  let mode, fill, paint;
  for (let i = 0; i < members.length; i++) {
    const setting = settings[i];
    if (!setting) return false;
    for (const key in baseline.shape) {
      const name = key as keyof typeof baseline.shape;
      if (name !== "thickness" && baseline.shape[name] !== setting.shape[name]) return false;
    }
    const style = getComputedStyle(members[i]!);
    const currentMode = style.getPropertyValue("--lenso-glass-refraction-mode").trim() || "on";
    const currentFill = style.getPropertyValue("--lenso-glass-material-fill");
    const currentPaint = style.getPropertyValue("--lenso-glass-preference-paint");
    if (i && (mode !== currentMode || fill !== currentFill || paint !== currentPaint)) return false;
    mode = currentMode;
    fill = currentFill;
    paint = currentPaint;
  }
  return true;
}

/** Use the native lens recipe for both the changing member edges and the neck. */
export function createFusionOptics(surface: HTMLElement, bend = true) {
  const fieldsRenderer = bend ? createFusionFieldRenderer() : undefined;
  const contourRenderer = createFusionContourRenderer();
  const contourMask = createFusionMask(surface);
  const opticalMask = bend ? createFusionMask(surface) : undefined;
  const shadow = createFusionShadow(surface);
  surface.style.visibility = "hidden";
  surface.style.setProperty("--lenso-fusion-opacity", "0");
  const edge = document.createElement("canvas");
  edge.className = stylex.props(glassContainerStyles.outline).className ?? "";
  edge.setAttribute("aria-hidden", "true");
  edge.setAttribute("data-lenso-glass-outline", "");
  edge.style.visibility = "hidden";
  edge.style.zIndex = "-1";
  const pressLight = document.createElement("div");
  pressLight.className = stylex.props(glassContainerStyles.rim).className ?? "";
  pressLight.setAttribute("aria-hidden", "true");
  pressLight.setAttribute("data-lenso-glass-union-light", "");
  pressLight.style.zIndex = "-1";
  surface.after(edge, pressLight);
  let pending: Frame | undefined;
  let latest: Frame | undefined;
  let spare: ReturnType<typeof fusionSample> | undefined;
  let committed: (Plane & { outline: string }) | undefined;
  let running = false;
  let ready = false;
  let previousLight = "";
  let pressClarity = 0;
  let paintRim: (() => void) | undefined;
  let lightState: { shapes: FusionShape[]; members: HTMLElement[]; spacing: number } | undefined;
  let moving = false;
  let motionHidden = false;
  let sharedMaterial = false;
  let referenceContour = false;
  // The first group rim is painted synchronously: a surface can be revealed in
  // the same task, and an empty contour would flash before the worker replies.
  let contourPainted = false;
  let paintedOutline = "";
  let rimTicket = 0;
  let bootstrap: ReturnType<typeof createMaterialLens> | undefined;
  let bootstrapRecipe = "";
  let base: HTMLElement | undefined;
  let stopBase: (() => void) | undefined;
  let stopped = false;
  let current: GeometryLens[] = [];
  let retired: GeometryLens[] = [];
  const styled = new Set<HTMLElement>();
  const wanted = new Set<HTMLElement>();
  let revision = 0;
  let stopCopy: (() => void) | undefined;
  let copyContour: boolean | undefined;
  let stopPaint: (() => void) | undefined;
  let sharedPaint = "none";
  const showOptics = () => {
    if (!ready) return;
    // WebKit re-rasterizes copied SVG refraction under a moving mask. The
    // material base and live rim follow motion until an exact resting field is ready.
    const pendingMotion =
      base &&
      latest?.grouped &&
      sharedMaterial &&
      !refractsBackdrop() &&
      (moving || committed?.outline !== latest.outline);
    if (pendingMotion) {
      motionHidden = true;
      if (!surface.hasAttribute("data-lenso-fusion-moving"))
        surface.setAttribute("data-lenso-fusion-moving", "");
      if (surface.style.getPropertyValue("--lenso-fusion-opacity") !== "0")
        surface.style.setProperty("--lenso-fusion-opacity", "0");
    } else {
      surface.removeAttribute("data-lenso-fusion-moving");
      surface.style.removeProperty("--lenso-fusion-opacity");
      if (motionHidden) {
        motionHidden = false;
        // A skipped copy has no placement box; restart it once with resting geometry.
        stopCopy?.();
        stopCopy = undefined;
        startBackdrop();
      }
    }
  };
  const paintPreference = (paint: string) => {
    sharedPaint = paint;
    const value = ready && sharedMaterial ? paint : "none";
    for (const layer of [surface, base])
      if (layer && layer.style.getPropertyValue("--lenso-glass-preference-paint") !== value)
        layer.style.setProperty("--lenso-glass-preference-paint", value);
  };
  // A decoded field belongs to its original coordinate plane. Move the contour
  // immediately, but publish a new optical plane only with its decoded inputs.
  const placeOptics = () => {
    if (!committed || !latest || !opticalMask) return;
    surface.style.left = `${committed.left}px`;
    surface.style.top = `${committed.top}px`;
    surface.style.width = `${committed.width}px`;
    surface.style.height = `${committed.height}px`;
    surface.style.maskImage = opticalMask.update(
      committed.width,
      committed.height,
      latest.outline,
      latest.left - committed.left,
      latest.top - committed.top,
      committed.outline,
    );
    surface.style.clipPath = "none";
  };
  const clearMember = (member: HTMLElement) => {
    setFused(member, false);
    member.style.removeProperty("--lenso-glass-interaction-fill");
    member.style.removeProperty("--lenso-fusion-preference-paint");
    member.style.removeProperty("--lenso-fusion-filter");
    member.style.removeProperty("--lenso-fusion-rim");
    member.style.removeProperty("--lenso-fusion-source-reach");
    member.style.removeProperty("--lenso-fusion-rim-size");
    member.style.removeProperty("--lenso-fusion-rim-position");
    member.style.removeProperty("--lenso-fusion-opacity");
    member.style.removeProperty("--lenso-fusion-shadow");
    member.style.removeProperty("--lenso-fusion-local-light");
    lightLabel(member);
    styled.delete(member);
  };
  const hideMembers = (members: HTMLElement[]) => {
    for (const member of members) {
      if (!wanted.has(member) || !member.isConnected) continue;
      if (styled.has(member) && member.hasAttribute("data-lenso-glass-fused")) continue;
      setFused(member, true);
      member.style.setProperty("--lenso-glass-interaction-fill", "transparent");
      member.style.setProperty("--lenso-fusion-preference-paint", "none");
      member.style.setProperty("--lenso-fusion-local-light", "hidden");
      member.style.setProperty("--lenso-fusion-filter", "none");
      member.style.setProperty("--lenso-fusion-rim", "none");
      member.style.setProperty("--lenso-fusion-opacity", "0");
      member.style.setProperty("--lenso-fusion-shadow", "none");
      styled.add(member);
    }
  };
  const paintLight = (repaint = true) => {
    if (!lightState) return;
    const { shapes, members } = lightState;
    const layers: string[] = [];
    const lights: { x: number; y: number; radius: number; opacity: number }[] = [];
    members.forEach((member, index) => {
      const light = member.querySelector<HTMLElement>('[data-lenso-slot="glass-press-highlight"]');
      if (!light) return;
      const style = getComputedStyle(light);
      const opacity = Number(style.opacity);
      if (!opacity) return;
      const shape = shapes[index]!;
      const pointer = getComputedStyle(member);
      const { x, y, w } = planePoint(
        shape,
        (shape.width * parseFloat(pointer.getPropertyValue("--lg-light-x") || "50%")) / 100,
        (shape.height * parseFloat(pointer.getPropertyValue("--lg-light-y") || "50%")) / 100,
      );
      if (w <= 1e-6) return;
      const radius = parseFloat(pointer.getPropertyValue("--lg-light-radius")) || 240;
      lights.push({ x, y, radius, opacity });
      const fill =
        pointer.getPropertyValue("--lenso-glass-press-fill").trim() ||
        pointer.getPropertyValue("--lenso-glass-active-fill").trim() ||
        pointer.getPropertyValue("--lenso-glass-default-active-fill").trim() ||
        style.backgroundColor;
      const color = (strength: number) =>
        `color-mix(in srgb, ${fill} ${opacity * strength * 100}%, transparent)`;
      layers.push(
        `radial-gradient(circle ${radius}px at ${x}px ${y}px, ${color(1)}, ${color(5 / 7)} 50%, transparent)`,
      );
    });
    members.forEach((member, index) => {
      const shape = shapes[index]!;
      const strength = Math.max(
        0,
        ...lights.map(
          ({ x, y, radius, opacity }) =>
            opacity *
            lightStrength(
              Math.hypot(shape.x + shape.width / 2 - x, shape.y + shape.height / 2 - y),
              radius,
            ),
        ),
      );
      lightLabel(member, lights.length ? strength : undefined);
    });
    const clarity = Math.max(0, ...lights.map((light) => light.opacity));
    if (clarity !== pressClarity) {
      pressClarity = clarity;
      if (repaint) paintRim?.();
    }
    const background = layers.join(", ") || "none";
    if (background !== previousLight) {
      previousLight = background;
      pressLight.style.backgroundImage = background;
    }
  };
  let stopMarks: (() => void) | undefined;
  let sampled: HTMLElement | null = null;
  let composite: HTMLElement | undefined;
  const local = watchAutomaticBackdrop(surface, () => startBackdrop());
  const startBackdrop = () => {
    if (stopped) return;
    const backdrop = bend && findBackdrop(surface);
    if (backdrop) local.stop();
    const source = bend && sceneFusions.has(surface) ? backdrop || local.read() : null;
    const layered = layerOwner(surface);
    if (source !== sampled || composite !== layered) {
      stopCopy?.();
      stopCopy = undefined;
      stopBase?.();
      stopBase = undefined;
      base?.remove();
      base = undefined;
      sampled = source;
      composite = layered;
    }
    const reveal = () => {
      if (stopped) return;
      ready = true;
      paintPreference(sharedPaint);
      if (current.length || sampled) showOptics();
      edge.style.removeProperty("visibility");
      shadow.visible(referenceContour);
      if (sharedMaterial) hideMembers([...wanted]);
      paintLight();
    };
    if (source) {
      stopPaint?.();
      stopPaint = undefined;
      if (stopCopy && ready) return;
      stopCopy ??= attachBackdropTexture(
        surface,
        source,
        undefined,
        !backdrop || !source.childNodes.length,
      );
      reveal();
      return;
    }
    if (backdrop) {
      if (copyContour !== referenceContour) {
        copyContour = referenceContour;
        stopCopy?.();
        stopCopy = undefined;
        stopBase?.();
        stopBase = undefined;
        base?.remove();
        base = undefined;
      }
      if (!base && bootstrap && sharedMaterial) {
        base = document.createElement("div");
        base.className = surface.className;
        base.setAttribute("aria-hidden", "true");
        base.setAttribute("data-lenso-glass-material-base", "");
        base.setAttribute("data-material-filter", "");
        base.style.cssText = surface.style.cssText;
        base.style.removeProperty("--lenso-fusion-opacity");
        base.style.setProperty("--lg-filter", bootstrap.filter);
        surface.before(base);
        stopBase = copyBackdrop(
          base,
          backdrop,
          true,
          reveal,
          0,
          false,
          referenceContour ? shadow.input : undefined,
        );
      }
      stopCopy ??= copyBackdrop(
        surface,
        backdrop,
        true,
        undefined,
        80,
        false,
        referenceContour ? shadow.input : undefined,
      );
    } else if (!bend || refractsBackdrop()) reveal();
    else stopPaint ??= paintMaterialBackdrop(surface, true, true, reveal);
  };
  const render = async ({
    left,
    top,
    width,
    height,
    shapes,
    spacing,
    members,
    outline,
    grouped,
    revision: renderedRevision,
    settings,
  }: Frame) => {
    const sample = fusionGeometry(shapes, spacing, grouped);
    const baseline = settings.find(Boolean);
    if (!baseline || !fieldsRenderer) return;
    const reference = members[settings.indexOf(baseline)]!;
    surface.style.setProperty("--lg-blur", `${baseline.shape.sourceBlur ?? 3}px`);
    surface.style.setProperty(
      "--lenso-glass-face-opacity",
      getComputedStyle(reference).getPropertyValue("--lenso-glass-face-opacity") || "1",
    );
    const recipe = JSON.stringify(settings.map((setting) => setting?.shape));
    const material = getComputedStyle(surface);
    const tint = material.getPropertyValue("--lenso-glass-container-tint").trim();
    const thickness = Math.max(
      ...shapes.map((s) => Math.min(24, Math.max(8, Math.min(s.width, s.height) * 0.2))),
    );
    const unified = sharesFusionMaterial(surface, members, settings);
    const bridgeShape = {
      ...(unified ? groupMaterial(baseline.shape) : baseline.shape),
      thickness,
      materialTint: tint || baseline.shape.materialTint,
    };
    // The live vector mask and exterior canvas already own these outputs for
    // a shared plane. Do not rasterize or encode fields that it never displays.
    const fields = await fieldsRenderer.render({
      width,
      height,
      shape: bridgeShape,
      shapes,
      spacing,
      grouped,
      unified,
    });
    if (stopped || !fields) return;
    surface.setAttribute("data-lenso-fusion-compute", fieldsRenderer.backend);
    surface.setAttribute("data-lenso-fusion-field", fields.accelerated ? "gpu" : "cpu");
    const bridge = createGeometryLens(
      width,
      height,
      bridgeShape,
      sample,
      unified ? { ...fields, contour: undefined } : fields,
    );
    const crops: ({ x: number; y: number; width: number; height: number } | undefined)[] = [];
    const tasks = settings.map((setting, index) => {
      if (!setting) return undefined;
      if (unified) return undefined;
      const at = shapes[index]!;
      const scaleX = at.width / setting.width;
      const scaleY = at.height / setting.height;
      const shared =
        !at.axes &&
        baseline.shape.zoom === 1 &&
        Object.entries(baseline.shape).every(
          ([key, value]) =>
            key === "thickness" ||
            key === "materialTint" ||
            value === setting.shape[key as keyof typeof setting.shape],
        );
      crops[index] = shared
        ? { x: -at.x / scaleX, y: -at.y / scaleY, width: width / scaleX, height: height / scaleY }
        : undefined;
      const axes = at.axes && dualAxes(at.axes);
      return createGeometryLens(
        setting.width,
        setting.height,
        { ...setting.shape, thickness: thickness / Math.sqrt(scaleX * scaleY) },
        (x, y) => {
          const world = planePoint(at, x * scaleX, y * scaleY);
          if (world.w <= 1e-6) return { nx: 0, ny: 0, distance: -1e6 };
          const point = sample(world.x, world.y);

          let nx = axes ? axes[0] * point.nx + axes[1] * point.ny : point.nx,
            ny = axes ? axes[2] * point.nx + axes[3] * point.ny : point.ny;
          if (at.perspective) {
            // Undo the projection's local derivative for member displacement.
            const [gx, gy] = at.perspective;
            const u = x * scaleX - at.width / 2 - (at.anchor?.[0] ?? 0),
              v = y * scaleY - at.height / 2 - (at.anchor?.[1] ?? 0);
            const w = 1 + gx * u + gy * v,
              slope = gx * nx + gy * ny;
            nx = w * (nx + u * slope);
            ny = w * (ny + v * slope);
          }
          return {
            ...point,
            nx,
            ny,
            distance: point.distance / Math.sqrt(scaleX * scaleY),
            thickness:
              point.thickness === undefined
                ? undefined
                : point.thickness / Math.sqrt(scaleX * scaleY),
            localY: point.localY === undefined ? undefined : point.localY / scaleY,
            localHeight: point.localHeight === undefined ? undefined : point.localHeight / scaleY,
          };
        },
        shared
          ? {
              ...fields,
              contour: setting.shape.materialTint ? undefined : fields.contour,
              silhouette: undefined,
              scale: fields.scale / Math.sqrt(scaleX * scaleY),
            }
          : undefined,
        crops[index],
      );
    });
    const results = await Promise.allSettled([bridge, ...tasks]);
    const generated = results.flatMap((result) =>
      result.status === "fulfilled" && result.value ? [result.value] : [],
    );
    if (
      stopped ||
      (unified && sampled) ||
      unified !== sharedMaterial ||
      members.length !== wanted.size ||
      members.some((member) => !wanted.has(member)) ||
      recipe !== JSON.stringify(members.map((member) => readLens(member)?.shape)) ||
      results.some((result) => result.status === "rejected")
    ) {
      generated.forEach((lens) => lens.destroy());
      if (!stopped && results.some((result) => result.status === "rejected"))
        throw new Error("Unable to render the combined glass lens");
      return;
    }
    const neck = (results[0] as PromiseFulfilledResult<GeometryLens>).value;
    const bridgeMask = unified ? "" : fusionMasks(width, height, shapes, spacing, outline).bridge;
    if (unified) {
      committed = { left, top, width, height, outline };
      placeOptics();
    } else if (renderedRevision === revision) {
      surface.style.maskImage = bridgeMask;
      surface.style.clipPath = "none";
    }
    surface.style.zIndex = unified ? "-1" : "1";
    surface.style.setProperty("--lg-filter", neck.filter);
    surface.style.setProperty("--lg-source-reach", String(neck.sourceReach));
    surface.setAttribute("data-material-filter", "");
    surface.style.removeProperty("visibility");
    if (ready || !unified) edge.style.removeProperty("visibility");
    const rim = surface.querySelector<HTMLElement>(":scope > div");
    if (rim) rim.style.backgroundImage = unified ? "none" : neck.rim;
    if (renderedRevision === revision) {
      const mask = unified ? contourMask.update(width, height, outline) : bridgeMask;
      edge.style.maskImage = referenceContour ? "none" : mask;
      pressLight.style.maskImage = mask;
      pressLight.style.clipPath = "none";
    }
    pressLight.style.zIndex = unified ? "-1" : "2";
    edge.style.zIndex = unified ? "-1" : "1";
    members.forEach((member, index) => {
      const result = results[index + 1];
      const lens = result?.status === "fulfilled" ? result.value : undefined;
      if (!member.isConnected || !wanted.has(member)) return;
      if (unified && ready) {
        if (styled.has(member) && member.hasAttribute("data-lenso-glass-fused")) return;
        setFused(member, true);
        member.style.setProperty("--lenso-glass-interaction-fill", "transparent");
        member.style.setProperty("--lenso-fusion-preference-paint", "none");
        member.style.setProperty("--lenso-fusion-filter", "none");
        member.style.setProperty("--lenso-fusion-rim", "none");
        member.style.setProperty("--lenso-fusion-opacity", "0");
        member.style.setProperty("--lenso-fusion-shadow", "none");
        member.style.setProperty("--lenso-fusion-local-light", "hidden");
        styled.add(member);
        return;
      }
      if (!lens) return;
      setFused(member, false);
      member.style.removeProperty("--lenso-glass-interaction-fill");
      member.style.removeProperty("--lenso-fusion-preference-paint");
      member.style.removeProperty("--lenso-fusion-opacity");
      member.style.removeProperty("--lenso-fusion-shadow");
      member.style.removeProperty("--lenso-fusion-local-light");
      member.style.setProperty("--lenso-fusion-filter", lens.filter);
      member.style.setProperty("--lenso-fusion-rim", lens.rim);
      member.style.setProperty("--lenso-fusion-source-reach", String(lens.sourceReach));
      const crop = crops[index];
      if (crop) {
        member.style.setProperty("--lenso-fusion-rim-size", `${crop.width}px ${crop.height}px`);
        member.style.setProperty("--lenso-fusion-rim-position", `${crop.x}px ${crop.y}px`);
      } else {
        member.style.removeProperty("--lenso-fusion-rim-size");
        member.style.removeProperty("--lenso-fusion-rim-position");
      }
      styled.add(member);
    });
    if (ready) showOptics();
    // Keep the preceding filter alive until copied backdrop layers have read the new URL.
    retired.forEach((lens) => lens.destroy());
    retired = current;
    current = generated;
    if (ready && sharedMaterial) hideMembers(members);
    startBackdrop();
  };
  const drain = async () => {
    running = true;
    try {
      while (pending && !stopped) {
        const frame = pending;
        pending = undefined;
        await render(frame);
      }
    } catch (error) {
      if (stopped) return;
      for (const member of styled) clearMember(member);
      surface.hidden = true;
      console.error(error);
    } finally {
      running = false;
    }
  };
  const positionLayers = (width: number, height: number, retainEdge = false) => {
    for (const layer of [edge, pressLight, base]) {
      if (!layer || (layer === edge && retainEdge)) continue;
      const padding = layer === edge && referenceContour ? 24 : 0;
      layer.style.left = `${(parseFloat(surface.style.left) || 0) - padding}px`;
      layer.style.top = `${(parseFloat(surface.style.top) || 0) - padding}px`;
      layer.style.width = `${width + padding * 2}px`;
      layer.style.height = `${height + padding * 2}px`;
    }
  };
  return {
    motion(active: boolean) {
      moving = active;
      showOptics();
    },
    restore() {
      const delayed = [...styled].some(
        (member) => member.hasAttribute("data-copy") || member.hasAttribute("data-material-paints"),
      );
      wanted.clear();
      shadow.visible(false);
      paintPreference("none");
      pending = undefined;
      ++rimTicket;
      contourRenderer.cancel();
      contourPainted = false;
      if (surface.hasAttribute("data-lenso-fusion-contour-compute"))
        surface.setAttribute("data-lenso-fusion-contour-compute", "idle");
      surface.style.setProperty("--lenso-fusion-opacity", "0");
      pressLight.style.backgroundImage = "none";
      previousLight = "none";
      pressClarity = 0;
      paintRim = undefined;
      lightState = undefined;
      for (const member of styled) clearMember(member);
      return delayed ? 32 : 0;
    },
    retiring(width: number, height: number, shapes: FusionShape[], members: HTMLElement[]) {
      if (
        !width ||
        !height ||
        getComputedStyle(surface).getPropertyValue("--lg-material").trim() !== "apple"
      )
        return;
      referenceContour = false;
      shadow.visible(false);
      positionLayers(width, height);
      const edgePixels = new Uint8Array(Math.ceil(width * 2) * Math.ceil(height * 2));
      const outline = fusionOutline(width, height, shapes, 0, false, edgePixels);
      surface.style.maskImage = contourMask.update(width, height, outline);
      surface.style.clipPath = "none";
      if (base) {
        base.style.width = `${width}px`;
        base.style.height = `${height}px`;
        base.style.maskImage = contourMask.update(width, height, outline);
        base.style.clipPath = "none";
      }
      invalidateGroupRim(edge);
      paintFusionContour(
        edge,
        width,
        height,
        outline,
        fusionGeometry(shapes, 0),
        members[0] ? readLens(members[0])?.shape : undefined,
        edgePixels,
      );
    },
    lighting(shapes: FusionShape[], members: HTMLElement[], spacing: number) {
      lightState = { shapes, members, spacing };
      if (ready || !sharedMaterial) paintLight();
    },
    update(
      width: number,
      height: number,
      shapes: FusionShape[],
      spacing: number,
      members: HTMLElement[],
      grouped = false,
      measured?: Frame["settings"],
    ) {
      wanted.clear();
      for (const member of members) wanted.add(member);
      for (const member of styled) if (!members.includes(member)) clearMember(member);
      // Simulated DOM geometry checks have no material CSS or canvas renderer.
      if (getComputedStyle(surface).getPropertyValue("--lg-material").trim() !== "apple") {
        positionLayers(width, height);
        return;
      }
      const settings = measured ?? members.map((member) => readLens(member));
      const baseline = settings.find(Boolean);
      const wasShared = sharedMaterial;
      sharedMaterial = sharesFusionMaterial(surface, members, settings);
      const contourShape: Shape | undefined =
        baseline && (sharedMaterial ? groupMaterial(baseline.shape) : baseline.shape);
      // Entering the shared-contour mode repaints the reused canvas synchronously
      // so the preceding member bitmap never shows through a widened rim.
      if ((contourShape?.materialSurface === "group") !== referenceContour) contourPainted = false;
      referenceContour = contourShape?.materialSurface === "group";
      // The group contour strokes a vector path; only the pixel contour uses
      // the raster support list produced alongside that path.
      const edgePixels = referenceContour
        ? undefined
        : new Uint8Array(Math.ceil(width * 2) * Math.ceil(height * 2));
      const sample = fusionGeometry(shapes, spacing, grouped);
      const path = fusionPath(width, height, shapes, spacing, grouped, edgePixels, sample);
      const outline = outlineURL(width, height, path);
      latest = {
        left: parseFloat(surface.style.left) || 0,
        top: parseFloat(surface.style.top) || 0,
        width,
        height,
        shapes,
        spacing,
        members,
        outline,
        grouped,
        revision: ++revision,
        settings,
      };
      if (bend) pending = latest;
      if (bend && baseline?.shape.appleMode) {
        const next = fusionSample(shapes, spacing, grouped, spare);
        spare = sceneFusions.get(surface);
        sceneFusions.set(surface, {
          ...next,
          revision,
          shortSide: Math.min(baseline.width, baseline.height),
          lens: {
            ...baseline,
            width,
            height,
            radius: 0,
            shape: {
              ...baseline.shape,
              materialSize: contourShape?.materialSize ?? baseline.shape.materialSize,
            },
          },
        });
        if (!stopMarks) stopMarks = watchBackdropMarks(startBackdrop);
        else startBackdrop();
      }
      const reference = members[settings.findIndex(Boolean)];
      paintPreference(
        sharedMaterial && reference
          ? getComputedStyle(reference).getPropertyValue("--lenso-glass-preference-paint").trim() ||
              "none"
          : "none",
      );
      if (referenceContour) shadow.update(width, height, path, contourShape?.appleMode === "dark");
      shadow.visible(ready && referenceContour);
      // A single rounded capsule keeps its synchronous strip-reuse path; only a
      // contour that must sample the shared field moves off the main thread.
      const asyncContour =
        referenceContour && contourShape?.appleMode === "light" && !sample.roundedRect;
      // Do not stretch the previous contour over a different plane while the
      // worker is painting. Commit the new bitmap and bounds together.
      positionLayers(width, height);
      const plane = latest;
      paintRim = () => {
        const shape = contourShape && {
          ...contourShape,
          materialClarity:
            (contourShape.materialProfile === "clear" ? 1 : (contourShape.materialClarity ?? 0)) *
              (1 - pressClarity) +
            pressClarity,
        };
        // Group-light rasterization is the only unbounded per-pixel path; every
        // later geometry or press-clarity change is coalesced off the main thread.
        const ticket = ++rimTicket;
        if (
          asyncContour &&
          shape &&
          paintGroupRim(
            edge,
            width,
            height,
            shape,
            sceneFusions.get(surface) ?? fusionSample(shapes, spacing, grouped),
          )
        ) {
          contourRenderer.cancel();
          contourPainted = true;
          paintedOutline = outline;
          const engine = navigator.gpu ? "webgpu" : "webgl";
          if (surface.dataset["lensoFusionContourCompute"] !== engine)
            surface.dataset["lensoFusionContourCompute"] = engine;
          return;
        }
        invalidateGroupRim(edge);
        // Running the synchronous field sampler while the pipeline compiles can
        // block the first few frames of a drag. Resume only the latest request.
        const warming = asyncContour && shape && pendingGroupRim();
        if (asyncContour && shape && (warming || (contourPainted && paintedOutline === outline))) {
          if (warming) {
            void warming.then((ready) => {
              if (ready && !stopped && latest === plane && ticket === rimTicket) paintRim?.();
            });
          }
          surface.setAttribute("data-lenso-fusion-contour-compute", contourRenderer.backend);
          contourRenderer.request({ width, height, shapes, spacing, grouped, shape }, (image) => {
            if (stopped || latest !== plane || ticket !== rimTicket) return;
            surface.setAttribute("data-lenso-fusion-contour-compute", contourRenderer.backend);
            // The completed job can precede the latest pointer update.
            // Its origin belongs to this bitmap, not the current surface.
            edge.style.left = `${plane.left - 24}px`;
            edge.style.top = `${plane.top - 24}px`;
            edge.style.width = `${width + 48}px`;
            edge.style.height = `${height + 48}px`;
            paintFusionContourPixels(edge, width, height, image);
          });
          return;
        }
        // A synchronous repaint owns the canvas; drop older queued worker pixels.
        contourRenderer.cancel();
        paintFusionContour(edge, width, height, outline, sample, shape, edgePixels, {
          shapes,
          spacing,
          grouped,
        });
        contourPainted = true;
        paintedOutline = outline;
        if (referenceContour) surface.setAttribute("data-lenso-fusion-contour-compute", "idle");
      };
      // Read the press spring for this geometry before the expensive rim pass.
      // A clarity change used to render the same geometry twice in one frame.
      lightState = { shapes, members, spacing };
      if (ready || !sharedMaterial) paintLight(false);
      paintRim();
      const mask = sharedMaterial
        ? contourMask.update(width, height, outline, 0, 0, undefined, path)
        : fusionMasks(width, height, shapes, spacing, outline).bridge;
      edge.style.maskImage = referenceContour ? "none" : mask;
      if (!sharedMaterial && wasShared) {
        committed = undefined;
        for (const member of styled) clearMember(member);
        stopBase?.();
        stopBase = undefined;
        base?.remove();
        base = undefined;
        bootstrapRecipe = "";
        ready = false;
      }
      const materialShape = baseline && groupMaterial(baseline.shape);
      const recipe = materialShape && JSON.stringify(materialShape);
      if (sampled && sharedMaterial && baseline && reference) {
        // The scene consumes live geometry directly. Waiting for SVG maps here
        // would pin the texture to the previous bounds during a drag.
        pending = undefined;
        committed = undefined;
        surface.style.zIndex = "-1";
        surface.style.removeProperty("visibility");
        surface.style.setProperty("--lg-blur", `${baseline.shape.sourceBlur ?? 3}px`);
        surface.style.setProperty(
          "--lenso-glass-face-opacity",
          getComputedStyle(reference).getPropertyValue("--lenso-glass-face-opacity") || "1",
        );
        // Even writing the same attribute value delivers a content mutation.
        // Preserve retained backgrounds when only the fused geometry moved.
        if (surface.dataset["lensoFusionField"] !== "scene")
          surface.setAttribute("data-lenso-fusion-field", "scene");
        showOptics();
      } else if (!bend && baseline && reference) {
        surface.style.removeProperty("visibility");
        surface.style.backgroundColor = "var(--lenso-glass-container-tint, transparent)";
        surface.style.setProperty(
          "--lg-filter",
          materialBackdropTone(getComputedStyle(reference), baseline),
        );
        surface.style.zIndex = sharedMaterial ? "-1" : "1";
        startBackdrop();
      } else if (baseline && sharedMaterial && recipe !== bootstrapRecipe) {
        bootstrapRecipe = recipe!;
        const previous = bootstrap;
        // The backing follows the live silhouette without stretching a shade image
        // from an earlier shape. The decoded optical plane supplies exact shading.
        bootstrap = createMaterialLens(materialShape!);
        if (base) base.style.setProperty("--lg-filter", bootstrap.filter);
        if (previous) requestAnimationFrame(() => requestAnimationFrame(() => previous.destroy()));
        if (!current.length) surface.style.setProperty("--lg-filter", bootstrap.filter);
        surface.setAttribute("data-material-filter", "");
        surface.style.zIndex = "-1";
        surface.style.removeProperty("visibility");
        startBackdrop();
      }
      if (base) {
        base.style.width = `${width}px`;
        base.style.height = `${height}px`;
        base.style.maskImage = mask;
        base.style.clipPath = "none";
      }
      surface.style.maskImage = mask;
      surface.style.clipPath = "none";
      if (sharedMaterial && committed) placeOptics();
      pressLight.style.maskImage = mask;
      pressLight.style.clipPath = "none";
      pressLight.style.zIndex = sharedMaterial ? "-1" : "2";
      edge.style.zIndex = sharedMaterial ? "-1" : "1";
      if (ready && sharedMaterial) hideMembers(members);
      if (bend) {
        if (pending && !running) void drain();
      } else {
        surface.style.setProperty("--lg-blur", `${baseline?.shape.sourceBlur ?? 3}px`);
        edge.style.removeProperty("visibility");
        shadow.visible(referenceContour);
      }
    },
    destroy() {
      stopped = true;
      stopMarks?.();
      local.stop();
      sceneFusions.delete(surface);
      fieldsRenderer?.destroy();
      releaseGroupRim(edge);
      contourRenderer.destroy();
      surface.removeAttribute("data-lenso-fusion-compute");
      surface.removeAttribute("data-lenso-fusion-field");
      surface.removeAttribute("data-lenso-fusion-contour-compute");
      surface.removeAttribute("data-lenso-fusion-moving");
      contourMask.destroy();
      opticalMask?.destroy();
      shadow.destroy();
      edge.remove();
      pressLight.remove();
      pending = undefined;
      for (const member of styled) clearMember(member);
      stopCopy?.();
      stopBase?.();
      base?.remove();
      stopPaint?.();
      bootstrap?.destroy();
      current.forEach((lens) => lens.destroy());
      retired.forEach((lens) => lens.destroy());
      surface.style.removeProperty("--lenso-fusion-opacity");
      surface.style.removeProperty("--lg-filter");
      surface.style.removeProperty("--lg-source-reach");
      surface.style.removeProperty("--lenso-glass-preference-paint");
      surface.style.removeProperty("visibility");
      surface.style.removeProperty("z-index");
      surface.style.removeProperty("clip-path");
      if (!bend) surface.style.removeProperty("background-color");
      surface.removeAttribute("data-material-filter");
    },
  };
}
