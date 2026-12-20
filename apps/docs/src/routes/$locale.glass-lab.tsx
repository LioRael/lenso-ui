import { createFileRoute } from "@tanstack/react-router";
import { GlassSceneLab } from "../components/glass-scene-lab";
import { GlassLab } from "../components/glass-lab";
export const Route = createFileRoute("/$locale/glass-lab")({
  validateSearch: (search) => ({
    gpu:
      search["gpu"] === "menu"
        ? "menu"
        : search["gpu"] === 1 || search["gpu"] === "1"
          ? 1
          : undefined,
  }),
  head: () => ({ meta: [{ title: "Liquid Glass · Lenso UI" }] }),
  component: () => {
    const { locale } = Route.useParams();
    const { gpu } = Route.useSearch();
    if (gpu) return <GlassSceneLab menu={gpu === "menu"} cn={locale === "cn"} />;
    return <GlassLab locale={locale === "cn" ? "cn" : "en"} />;
  },
});
