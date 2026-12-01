<script lang="ts">
  import { vibrantStyles } from "@lenso/tokens/materials";
  import { sheetStyles } from "@lenso/tokens/sheet";
  import type { ComponentProps } from "svelte";
  import { DrawerHandle as Part } from "@ui-sdk/svelte/drawer";
  import { attributes, styled, type StyleXProps } from "../styled.js";

  type Props = ComponentProps<typeof Part> & StyleXProps;
  let { children: content, xstyle, class: className, style, ...rest }: Props = $props();
  const presentation = $derived(styled(sheetStyles.handle, xstyle, className, style));
</script>

<Part data-lenso-slot="sheet-handle" aria-label="Resize sheet" {...rest} {...presentation}>
  {#snippet children(state)}
    {#if content}
      {@render content(state)}
    {:else}
      <span data-lenso-slot="sheet-handle-bar" {...attributes(vibrantStyles.fill, vibrantStyles.primaryFill, sheetStyles.handleBar)}></span>
    {/if}
  {/snippet}
</Part>
