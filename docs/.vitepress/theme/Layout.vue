<script lang="ts">
import DefaultTheme from "vitepress/theme";
import { defineComponent, h } from "vue";
import BowerLightbox from "./BowerLightbox.vue";

export default defineComponent({
  name: "BowerLayout",
  setup() {
    return () => [h(DefaultTheme.Layout), h(BowerLightbox)];
  },
});
</script>
