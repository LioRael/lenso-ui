"use client";

import {
  type RefObject,
  useImperativeHandle,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import NextLink from "fumadocs-core/link";
import * as stylex from "@stylexjs/stylex";
import { Button, Glass, Link, Menu, ThemeScope } from "@lenso/ui";
import {
  Sliders,
  Check,
  Layers,
  Palette,
  Play,
  Pause,
  Sun,
  Moon,
  ChevronRight,
  Archive,
  PaperPlane,
  Folder,
  Envelope,
  Cloud,
  MusicNote,
  Picture,
  Gear,
  Magnifier,
  Bell,
  Star,
  Heart,
  Bookmark,
  Camera,
  Calendar,
  Headphones,
} from "@gravity-ui/icons";
import { glassLab as s } from "@/styles/glass-lab.stylex";
import { sceneStyles as g } from "@/styles/glass-scene.stylex";
import { startBackground, type Background } from "./glass-scene-background";

const items = [
  [Archive, "归档", "Archive"],
  [PaperPlane, "分享", "Share"],
  [Folder, "文件", "Files"],
  [Envelope, "收件箱", "Inbox"],
  [Cloud, "云盘", "Cloud"],
  [MusicNote, "音乐", "Music"],
  [Picture, "相册", "Photos"],
  [Camera, "相机", "Camera"],
  [Calendar, "日历", "Calendar"],
  [Bell, "提醒", "Alerts"],
  [Star, "收藏", "Favorites"],
  [Heart, "喜欢", "Likes"],
  [Bookmark, "书签", "Saved"],
  [Headphones, "播客", "Podcasts"],
  [Magnifier, "搜索", "Search"],
  [Gear, "设置", "Settings"],
] as const;
const backgrounds = [
  ["waves", "波纹", "Waves"],
  ["stripes", "彩条", "Stripes"],
  ["photo", "照片", "Photo"],
] as const;

const reducedMotion = "(prefers-reduced-motion: reduce)";
function watchMotion(update: () => void) {
  const media = matchMedia(reducedMotion);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

function Lens({
  index,
  cn,
  width,
  overlap,
}: {
  index: number;
  cn: boolean;
  width: number;
  overlap: boolean;
}) {
  const [Icon, zh, en] = items[index]!;
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number; startX: number; startY: number } | null>(
    null,
  );
  const size = Math.min(136, Math.floor((width - 32) / 2));
  const left = Math.floor(width / 4 - size / 2) + (index % 2) * Math.floor(width / 2);
  const top = 36 + Math.floor(index / 2) * 68;
  const shift = index === 3 && overlap ? -Math.floor(width / 2) + Math.floor(size * 0.45) : 0;
  const x = Math.max(-left, Math.min(width - size - left, offset.x + shift));
  const y = Math.max(-top, Math.min(552 - top, offset.y));
  const [picked, setPicked] = useState(false);
  const moved = useRef(false);
  const move = (nextX: number, nextY: number) =>
    setOffset({
      x: Math.max(-left, Math.min(width - size - left, nextX)) - shift,
      y: Math.max(-top, Math.min(552 - top, nextY)),
    });
  return (
    <Glass
      render={<button type="button" aria-label={cn ? zh : en} aria-pressed={picked} />}
      xstyle={g.lens}
      style={{
        position: "absolute",
        left,
        top,
        width: size,
        transform: `translate(${x}px,${y}px)`,
      }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        moved.current = false;
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: x, startY: y };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (!start || start.id !== e.pointerId) return;
        const dx = Math.round(e.clientX - start.x),
          dy = Math.round(e.clientY - start.y);
        if (!moved.current && Math.hypot(dx, dy) < 4) return;
        moved.current = true;
        move(start.startX + dx, start.startY + dy);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onClick={(e) => {
        if (!e.detail || !moved.current) setPicked(!picked);
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 32 : 8;
        const delta = {
          ArrowLeft: [-step, 0],
          ArrowRight: [step, 0],
          ArrowUp: [0, -step],
          ArrowDown: [0, step],
        }[e.key];
        if (delta) {
          e.preventDefault();
          move(x + delta[0]!, y + delta[1]!);
        }
      }}
    >
      <Icon width={17} height={17} aria-hidden="true" />
      <span>
        {cn ? zh : en}
        {picked ? " ✓" : ""}
      </span>
    </Glass>
  );
}

// A readout update should not reconcile the menu or the sixteen lenses.
function SceneReadout({
  cn,
  menu,
  playing,
  fallback,
  root,
  reportFps,
}: {
  cn: boolean;
  menu: boolean;
  playing: boolean;
  fallback: boolean;
  root: RefObject<HTMLDivElement | null>;
  reportFps: RefObject<((value: number) => void) | null>;
}) {
  const [panel, setPanel] = useState<"trigger" | "menu">("trigger");
  const [output, setOutput] = useState<"browser" | "local" | "direct">("browser");
  const [direct, setDirect] = useState(0);
  const [fps, setFps] = useState(0);
  useImperativeHandle(reportFps, () => setFps, [setFps]);
  useEffect(() => {
    const front = root.current;
    if (!front || fallback) return;
    const count = () => {
      if (menu) {
        const popup = front.querySelector(':scope > [data-lenso-slot="menu-popup"]');
        const owner = popup?.querySelector(
          ':scope > [data-lenso-slot="menu-surface"]:not([data-material-hidden])',
        );
        const target = owner ?? front.querySelector(':scope > [data-lenso-slot="menu-trigger"]');
        const face = target?.querySelector<HTMLCanvasElement>(
          'canvas[data-glass-renderer="texture-canvas"]',
        );
        setPanel(owner ? "menu" : "trigger");
        setOutput(!face ? "browser" : face.style.visibility === "hidden" ? "direct" : "local");
        return;
      }
      setDirect(
        [...front.querySelectorAll<HTMLCanvasElement>("canvas[data-glass-renderer]")].filter(
          (c) => c.style.visibility === "hidden",
        ).length,
      );
    };
    const observer = new MutationObserver((changes) => {
      // Animated transforms and filters cannot change the output mode.
      if (
        changes.some(
          (change) =>
            change.type === "childList" ||
            change.attributeName === "data-material-hidden" ||
            change.target instanceof HTMLCanvasElement,
        )
      )
        count();
    });
    observer.observe(front, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "data-material-hidden"],
    });
    count();
    return () => observer.disconnect();
  }, [root, menu, fallback]);
  return (
    <div {...stylex.props(g.numbers)}>
      <span>
        {fallback
          ? cn
            ? "照片回退"
            : "Photo fallback"
          : menu
            ? (panel === "trigger" ? (cn ? "触发器" : "Trigger") : cn ? "主菜单" : "Menu") +
              " · " +
              {
                browser: cn ? "浏览器合成" : "Browser",
                direct: cn ? "GPU 直接合成" : "Direct GPU",
                local: cn ? "实时纹理 · 独立输出" : "Live texture · Local",
              }[output]
            : (cn ? "直接合成" : "Direct") + " " + direct + " / 16"}
      </span>
      {!fallback && (
        <span>{playing ? (fps ? fps + " FPS" : "— FPS") : cn ? "背景已暂停" : "Paused"}</span>
      )}
    </div>
  );
}

export function GlassSceneLab({ cn, menu }: { cn: boolean; menu: boolean }) {
  const path = cn ? "/cn/glass-lab" : "/en/glass-lab";
  const appearance = cn ? "外观" : "Appearance";
  const canvas = useRef<HTMLCanvasElement>(null),
    root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [mode, setMode] = useState<Background>("waves");
  const reduced = useSyncExternalStore(
    watchMotion,
    () => matchMedia(reducedMotion).matches,
    () => true,
  );
  const [manual, setPlaying] = useState<boolean>();
  const playing = manual ?? !reduced;
  const [dark, setDark] = useState(false);
  const [overlap, setOverlap] = useState(false);
  const [revision, setRevision] = useState(0);
  const [fallback, setFallback] = useState(false);
  const reportFps = useRef<((value: number) => void) | null>(null);
  const playback = useRef({ mode, playing });
  const redraw = useRef<() => void>(() => {});
  useEffect(() => {
    playback.current = { mode, playing };
    redraw.current();
  }, [mode, playing]);
  useEffect(() => {
    const art = canvas.current,
      front = root.current;
    if (!art || !front || fallback) return;
    const controller = new AbortController();
    let renderer: Awaited<ReturnType<typeof startBackground>>;
    let starting = false;
    let frame = 0,
      seconds = 0,
      previous = 0,
      since = 0,
      frames = 0;
    const photo = new Image();
    const tick = (now: number) => {
      frame = 0;
      if (!renderer) return;
      const current = playback.current;
      if (previous && current.playing) seconds += Math.min(now - previous, 80) / 1000;
      previous = now;
      if (!renderer.draw(seconds, current.mode, photo)) {
        setFallback(true);
        return;
      }
      if (!current.playing) return;
      if (!since) since = now;
      else if (now - since >= 750) {
        reportFps.current?.(Math.round((frames * 1000) / (now - since)));
        frames = 0;
        since = now;
      }
      frames++;
      frame = requestAnimationFrame(tick);
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      previous = since = frames = 0;
      frame = requestAnimationFrame(tick);
    };
    redraw.current = refresh;
    photo.onload = refresh;
    photo.src = "/assets/demo/photos/2.jpg";
    const resize = () => {
      const w = front.clientWidth;
      if (!w) return;
      const ratio = devicePixelRatio;
      const box = front.parentElement!.getBoundingClientRect();
      const align = (v: number) => Math.round(v * ratio) / ratio - v + "px";
      for (const el of [art, front]) {
        el.style.left = align(box.left);
        el.style.top = align(box.top);
      }
      const width = Math.round(w * ratio);
      const height = Math.round(600 * ratio);
      if (art.width !== width) art.width = width;
      if (art.height !== height) art.height = height;
      if (renderer) {
        setWidth(w);
        refresh();
        return;
      }
      if (starting) return;
      starting = true;
      const fail = () => {
        if (!controller.signal.aborted) {
          setWidth(front.clientWidth);
          setFallback(true);
        }
      };
      void startBackground(art, front, controller.signal, fail).then((next) => {
        if (controller.signal.aborted) {
          next?.dispose();
          return;
        }
        if (!next) return fail();
        renderer = next;
        setWidth(front.clientWidth);
        refresh();
      }, fail);
    };
    const lost = () => {
      cancelAnimationFrame(frame);
      reportFps.current?.(0);
    };
    resize();
    art.addEventListener("webglcontextlost", lost);
    art.addEventListener("webglcontextrestored", resize);
    window.addEventListener("resize", resize);
    return () => {
      cancelAnimationFrame(frame);
      controller.abort();
      photo.onload = null;
      art.removeEventListener("webglcontextlost", lost);
      art.removeEventListener("webglcontextrestored", resize);
      window.removeEventListener("resize", resize);
      renderer?.dispose();
      redraw.current = () => {};
    };
  }, [fallback, menu]);
  return (
    <ThemeScope theme={dark ? "dark" : "light"} glassRefraction="on" xstyle={s.root}>
      <main id="main-content" {...stylex.props(g.page)}>
        <div {...stylex.props(s.labHeading)}>
          <Link render={<NextLink href={path} />}>← Liquid Glass</Link>
          <Button variant="bordered" onClick={() => setDark(!dark)}>
            {dark ? (cn ? "浅色外观" : "Light mode") : cn ? "深色外观" : "Dark mode"}
          </Button>
        </div>
        <div {...stylex.props(g.columns)}>
          <div {...stylex.props(g.stage)}>
            {fallback ? (
              <img
                alt=""
                src="/assets/demo/photos/2.jpg"
                data-lenso-backdrop=""
                {...stylex.props(g.plane, g.fallback)}
              />
            ) : (
              <canvas ref={canvas} aria-hidden="true" {...stylex.props(g.plane)} />
            )}
            <div ref={root} {...stylex.props(g.plane, menu && g.menuAnchor)}>
              {width > 0 &&
                (menu ? (
                  <Menu.Root>
                    <Menu.Trigger>
                      <Sliders width={18} height={18} aria-hidden="true" />
                      {cn ? "场景菜单" : "Scene menu"}
                    </Menu.Trigger>
                    <Menu.Content
                      align="center"
                      side="bottom"
                      aria-label={cn ? "场景设置" : "Scene settings"}
                    >
                      {!fallback && (
                        <>
                          <Menu.RadioGroup
                            aria-label={cn ? "背景" : "Background"}
                            value={mode}
                            onValueChange={(value) => {
                              if (value === "photo" || value === "waves" || value === "stripes")
                                setMode(value);
                            }}
                          >
                            {backgrounds.map(([id, zh, en]) => {
                              const Icon = { waves: Layers, stripes: Palette, photo: Picture }[id];
                              return (
                                <Menu.RadioItem key={id} value={id} closeOnSelect>
                                  <Menu.ItemIndicator>
                                    <Check />
                                  </Menu.ItemIndicator>
                                  <Menu.Item.Icon>
                                    <Icon width={20} height={20} />
                                  </Menu.Item.Icon>
                                  <Menu.Item.Label>{cn ? zh : en}</Menu.Item.Label>
                                </Menu.RadioItem>
                              );
                            })}
                          </Menu.RadioGroup>
                          <Menu.Separator />
                          <Menu.Item onSelect={() => setPlaying(!playing)}>
                            <Menu.Item.Icon>{playing ? <Pause /> : <Play />}</Menu.Item.Icon>
                            <Menu.Item.Label>
                              {playing ? (cn ? "暂停背景" : "Pause") : cn ? "播放背景" : "Play"}
                            </Menu.Item.Label>
                          </Menu.Item>
                        </>
                      )}
                      <Menu.Sub>
                        <Menu.SubTrigger>
                          <Menu.Item.Icon>{dark ? <Moon /> : <Sun />}</Menu.Item.Icon>
                          <Menu.Item.Label>{appearance}</Menu.Item.Label>
                          <Menu.Item.SubmenuIndicator>
                            <ChevronRight />
                          </Menu.Item.SubmenuIndicator>
                        </Menu.SubTrigger>
                        <Menu.SubContent aria-label={appearance}>
                          <Menu.Item onSelect={() => setDark(false)}>
                            <Menu.Item.Icon>
                              <Sun />
                            </Menu.Item.Icon>
                            <Menu.Item.Label>{cn ? "浅色" : "Light"}</Menu.Item.Label>
                          </Menu.Item>
                          <Menu.Item onSelect={() => setDark(true)}>
                            <Menu.Item.Icon>
                              <Moon />
                            </Menu.Item.Icon>
                            <Menu.Item.Label>{cn ? "深色" : "Dark"}</Menu.Item.Label>
                          </Menu.Item>
                        </Menu.SubContent>
                      </Menu.Sub>
                    </Menu.Content>
                  </Menu.Root>
                ) : (
                  items.map(([, , name], index) => (
                    <Lens key={revision + name} {...{ cn, index, width, overlap }} />
                  ))
                ))}
            </div>
          </div>
          <div {...stylex.props(g.panel)}>
            <h1 {...stylex.props(s.controlTitle)}>
              {menu
                ? cn
                  ? "玻璃菜单"
                  : "Glass menu"
                : cn
                  ? "GPU 直接合成"
                  : "Direct GPU composition"}
            </h1>
            <p {...stylex.props(s.note)}>
              {menu
                ? cn
                  ? "点击画布上的「场景菜单」，切换背景或展开「外观」子菜单。暂停背景后，可以仔细观察菜单边缘。"
                  : "Open the scene menu to switch backgrounds or explore the Appearance submenu. Pause to inspect the edges."
                : cn
                  ? "拖动任意玻璃，或用方向键移动。让两块玻璃重叠，再把它们分开，观察直接合成的数量。"
                  : "Drag a lens or move it with the arrow keys. Overlap two lenses, then separate them and watch the direct count."}
            </p>
            <SceneReadout
              cn={cn}
              menu={menu}
              playing={playing}
              fallback={fallback}
              root={root}
              reportFps={reportFps}
            />
            {!fallback && (
              <div {...stylex.props(s.actions)}>
                {backgrounds.map(([id, zh, en]) => (
                  <Button
                    key={id}
                    variant={mode === id ? "prominent" : "bordered"}
                    aria-pressed={mode === id}
                    onClick={() => setMode(id)}
                  >
                    {cn ? zh : en}
                  </Button>
                ))}
              </div>
            )}
            <div {...stylex.props(s.actions)}>
              {!fallback && (
                <Button variant="bordered" onClick={() => setPlaying(!playing)}>
                  {playing ? (cn ? "暂停背景" : "Pause") : cn ? "播放背景" : "Play"}
                </Button>
              )}
              {!menu && (
                <>
                  <Button
                    variant="bordered"
                    onClick={() => {
                      setOverlap(true);
                      setRevision(revision + 1);
                    }}
                  >
                    {cn ? "演示重叠" : "Overlap"}
                  </Button>
                  <Button
                    variant="bordered"
                    onClick={() => {
                      setOverlap(false);
                      setRevision(revision + 1);
                    }}
                  >
                    {cn ? "复位" : "Reset"}
                  </Button>
                </>
              )}
            </div>
            <Link render={<NextLink href={path + (menu ? "?gpu=1" : "?gpu=menu")} />}>
              {menu
                ? cn
                  ? "切换到 16 块玻璃 →"
                  : "Try 16 lenses →"
                : cn
                  ? "体验 Menu 组件 →"
                  : "Try Menu →"}
            </Link>
          </div>
        </div>
      </main>
    </ThemeScope>
  );
}
