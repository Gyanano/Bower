<script lang="ts">
import { useRoute } from "vitepress";
import { defineComponent, h, onBeforeUnmount, onMounted, ref, Teleport, watch } from "vue";

export default defineComponent({
  name: "BowerLightbox",
  setup() {
    const route = useRoute();
    const activeSrc = ref<string | null>(null);
    const activeAlt = ref("");
    const previousOverflow = ref("");

    const close = () => {
      if (activeSrc.value === null) {
        return;
      }
      activeSrc.value = null;
      activeAlt.value = "";
      if (typeof document !== "undefined") {
        document.body.style.overflow = previousOverflow.value;
      }
    };

    const onDocumentClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLImageElement)) {
        return;
      }
      if (target.closest("[data-bower-lightbox]")) {
        return;
      }
      if (!target.matches(".vp-doc img:not(.no-lightbox), .bower-hero-showcase img")) {
        return;
      }
      const src = target.currentSrc || target.src;
      if (!src) {
        return;
      }
      event.preventDefault();
      if (typeof document !== "undefined" && activeSrc.value === null) {
        previousOverflow.value = document.body.style.overflow;
        document.body.style.overflow = "hidden";
      }
      activeSrc.value = src;
      activeAlt.value = target.alt || "";
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && activeSrc.value !== null) {
        event.preventDefault();
        close();
      }
    };

    watch(
      () => route.path,
      () => {
        close();
      },
    );

    onMounted(() => {
      document.addEventListener("click", onDocumentClick);
      window.addEventListener("keydown", onKeyDown);
    });

    onBeforeUnmount(() => {
      document.removeEventListener("click", onDocumentClick);
      window.removeEventListener("keydown", onKeyDown);
      close();
    });

    return () => {
      if (!activeSrc.value) {
        return null;
      }
      return h(
        Teleport,
        { to: "body" },
        h(
          "div",
          {
            class: "bower-lightbox-backdrop",
            "data-bower-lightbox": "open",
            role: "dialog",
            "aria-modal": "true",
            "aria-label": activeAlt.value || "放大查看截图",
            onClick: (event: MouseEvent) => {
              if (event.target === event.currentTarget) {
                close();
              }
            },
          },
          [
            h("div", { class: "bower-lightbox-dialog" }, [
              h(
                "button",
                {
                  type: "button",
                  class: "bower-lightbox-close",
                  "aria-label": "关闭大图预览",
                  onClick: close,
                },
                "关闭 (Esc)",
              ),
              h("img", {
                class: "bower-lightbox-img",
                src: activeSrc.value,
                alt: activeAlt.value,
              }),
              activeAlt.value ? h("p", { class: "bower-lightbox-caption" }, activeAlt.value) : null,
            ]),
          ],
        ),
      );
    };
  },
});
</script>
