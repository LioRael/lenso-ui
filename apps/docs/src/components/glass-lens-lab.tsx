"use client";

// Lens controls adapted from Glisse. Copyright (c) 2026 Kelvin Zhang. MIT.
import { useState, type CSSProperties } from "react";
import * as stylex from "@stylexjs/stylex";
import { Button, GlassMagnifier, Slider } from "@lenso/ui";
import { glassLab as s } from "@/styles/glass-lab.stylex";

const defaults = { size: 150, depth: 0.55, bend: 1.7, dispersion: 1.4, zoom: 1.29, frost: 0 };
type Setting = keyof typeof defaults;
const controls: ReadonlyArray<{
  key: Setting;
  en: string;
  cn: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}> = [
  { key: "size", en: "Size", cn: "尺寸", min: 80, max: 240, step: 2, unit: " px" },
  { key: "depth", en: "Depth", cn: "折射区宽度", min: 0.05, max: 1, step: 0.01 },
  { key: "bend", en: "Bend", cn: "边缘弯折", min: -1, max: 3, step: 0.05 },
  { key: "dispersion", en: "Dispersion", cn: "色散", min: 0, max: 3, step: 0.05 },
  { key: "zoom", en: "Zoom", cn: "中心放大", min: 1, max: 2, step: 0.01, unit: "×" },
  { key: "frost", en: "Frost", cn: "磨砂", min: 0, max: 12, step: 0.5, unit: " px" },
];

export function GlassLensLab({ cn }: { cn: boolean }) {
  const [values, setValues] = useState(defaults);
  const style = {
    width: values.size,
    height: values.size,
    borderRadius: "50%",
    "--lg-glass-depth": String(values.depth),
    "--lg-glass-bend": String(values.bend),
    "--lg-glass-dispersion": String(values.dispersion),
    "--lg-glass-zoom": String(values.zoom),
    "--lg-blur": values.frost + "px",
  } as CSSProperties;
  return (
    <section aria-labelledby="lens-title" {...stylex.props(s.lensLab)}>
      <h2 id="lens-title" {...stylex.props(s.controlTitle)}>
        {cn ? "光学透镜" : "Optical lens"}
      </h2>
      <div {...stylex.props(s.layout)}>
        <div {...stylex.props(s.stage)}>
          <img
            src="/assets/demo/photos/3.jpg"
            alt=""
            data-lenso-backdrop=""
            {...stylex.props(s.photo)}
          />
          <GlassMagnifier
            render={<figure />}
            xstyle={s.lens}
            aria-label={cn ? "可移动透镜" : "Movable lens"}
            aria-describedby="lens-help"
            tabIndex={0}
            animated={false}
            style={style}
          />
        </div>
        <div {...stylex.props(s.controls)}>
          <p id="lens-help" {...stylex.props(s.note)}>
            {cn
              ? "拖动透镜，或聚焦后用方向键移动。按住 Shift 可加大步幅。"
              : "Drag the lens or focus it and use the arrow keys. Hold Shift for larger steps."}
          </p>
          {controls.map(({ key, cn: chinese, en, min, max, step, unit }) => {
            const label = cn ? chinese : en;
            return (
              <Slider
                key={key}
                min={min}
                max={max}
                step={step}
                value={values[key]}
                onValueChange={(value) =>
                  setValues((current) => ({
                    ...current,
                    [key]: typeof value === "number" ? value : value[0]!,
                  }))
                }
              >
                <div {...stylex.props(s.readout)}>
                  <Slider.Label>{label}</Slider.Label>
                  <span aria-hidden="true">
                    {values[key]}
                    {unit}
                  </span>
                </div>
                <Slider.Control>
                  <Slider.Track>
                    <Slider.Fill />
                    <Slider.Thumb aria-label={label} />
                  </Slider.Track>
                </Slider.Control>
              </Slider>
            );
          })}
          <Button variant="bordered" onClick={() => setValues(defaults)}>
            {cn ? "恢复透镜配方" : "Reset lens recipe"}
          </Button>
        </div>
      </div>
    </section>
  );
}
