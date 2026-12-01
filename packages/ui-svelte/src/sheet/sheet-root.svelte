<script module lang="ts">
  export type Props = ComponentProps<typeof Part> & Record<never, never>;
</script>

<script lang="ts">
  import type { ComponentProps } from "svelte";
  import { resolveSheetPhysics } from "@lenso/primitives/sheet/core";
  import { Drawer as Part } from "@ui-sdk/svelte/drawer";

  let { open = $bindable(), snapPoint = $bindable(), expandOnScroll = false, physics, ...rest }: Props = $props();
  const motion = $derived(resolveSheetPhysics(physics));
</script>

<Part {...rest} {expandOnScroll} physics={motion} bind:open bind:snapPoint />
