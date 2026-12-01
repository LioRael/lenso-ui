<script lang="ts">
  import { bindScrollBars } from "@lenso/glass";
  import {scrollBarStyles} from "@lenso/tokens/materials";
  import { sidebarStyles } from "@lenso/tokens/sidebar";
  import type { SvelteHTMLElements } from "svelte/elements";
  import { styled, type StyleXProps } from "../styled.js";

  let {
    xstyle,
    class: className,
    style,
    children,
    ...rest
  }: SvelteHTMLElements["nav"] & StyleXProps = $props();
  const presentation = $derived(styled([sidebarStyles.content, scrollBarStyles.body], xstyle, className, style));
</script>

<nav {@attach (node) => bindScrollBars(node, "sidebar")} data-lenso-slot="sidebar-content" {...rest} {...presentation}>
  {@render children?.()}
</nav>
