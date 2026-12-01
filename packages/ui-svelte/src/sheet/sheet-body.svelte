<script lang="ts">
  import { bindScrollBars } from "@lenso/glass";
  import {scrollBarStyles} from "@lenso/tokens/materials";
  import { sheetStyles } from "@lenso/tokens/sheet";
  import type { SvelteHTMLElements } from "svelte/elements";
  import { styled, type StyleXProps } from "../styled.js";

  let {
    xstyle,
    class: className,
    style,
    children,
    ...rest
  }: SvelteHTMLElements["div"] & StyleXProps = $props();
  const presentation = $derived(styled([sheetStyles.body, scrollBarStyles.body], xstyle, className, style));
</script>

<div {@attach (node) => bindScrollBars(node, "sheet")} data-lenso-slot="sheet-body" {...rest} {...presentation}>
  {@render children?.()}
</div>
