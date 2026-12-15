<script lang="ts">
import { useRoute } from "vitepress";
import {
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  Teleport,
  watch,
} from "vue";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface LightboxTarget {
  img: HTMLImageElement;
  trigger: HTMLElement | null;
}

function resolveLightboxTarget(target: EventTarget | null): LightboxTarget | null {
  if (!(target instanceof Element)) {
    return null;
  }
  if (target.closest("[data-bower-lightbox]")) {
    return null;
  }
  const triggerEl = target.closest<HTMLElement>("[data-bower-lightbox-trigger]");
  if (triggerEl) {
    const img = triggerEl.querySelector<HTMLImageElement>("img:not(.no-lightbox)");
    return img ? { img, trigger: triggerEl } : null;
  }
  if (
    target instanceof HTMLImageElement &&
    target.matches(".vp-doc img:not(.no-lightbox), .bower-hero-showcase img")
  ) {
    const fallbackTrigger =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    return { img: target, trigger: fallbackTrigger };
  }
  return null;
}

export default defineComponent({
  name: "BowerLightbox",
  setup() {
    const route = useRoute();
    const activeSrc = ref<string | null>(null);
    const activeAlt = ref("");
    const previousOverflow = ref("");
    const dialogRef = ref<HTMLElement | null>(null);
    const closeButtonRef = ref<HTMLButtonElement | null>(null);
    const openerRef = ref<HTMLElement | null>(null);

    const close = (options?: { restoreFocus?: boolean }) => {
      if (activeSrc.value === null) {
        return;
      }
      const opener = openerRef.value;
      openerRef.value = null;
      activeSrc.value = null;
      activeAlt.value = "";
      if (typeof document !== "undefined") {
        document.body.style.overflow = previousOverflow.value;
      }
      if (options?.restoreFocus !== false && opener) {
        void nextTick(() => {
          if (opener.isConnected) {
            opener.focus();
          }
        });
      }
    };

    const onDocumentClick = (event: MouseEvent) => {
      const resolved = resolveLightboxTarget(event.target);
      if (!resolved) {
        return;
      }
      const src = resolved.img.currentSrc || resolved.img.src;
      if (!src) {
        return;
      }
      event.preventDefault();
      if (typeof document !== "undefined" && activeSrc.value === null) {
        previousOverflow.value = document.body.style.overflow;
        document.body.style.overflow = "hidden";
      }
      openerRef.value = resolved.trigger;
      activeSrc.value = src;
      activeAlt.value = resolved.img.alt || "";
      void nextTick(() => {
        if (closeButtonRef.value) {
          closeButtonRef.value.focus();
        } else {
          dialogRef.value?.focus();
        }
      });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (activeSrc.value === null) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === "Tab") {
        const modal = dialogRef.value;
        if (!modal) {
          return;
        }
        const focusables = Array.from(
          modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.getClientRects().length > 0);
        if (focusables.length === 0) {
          event.preventDefault();
          modal.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !modal.contains(active) || active === modal) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
          return;
        }
        if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    watch(
      () => route.path,
      () => {
        close({ restoreFocus: false });
      },
    );

    onMounted(() => {
      document.addEventListener("click", onDocumentClick);
      window.addEventListener("keydown", onKeyDown);
    });

    onBeforeUnmount(() => {
      document.removeEventListener("click", onDocumentClick);
      window.removeEventListener("keydown", onKeyDown);
      close({ restoreFocus: false });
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
            ref: dialogRef,
            class: "bower-lightbox-backdrop",
            "data-bower-lightbox": "open",
            role: "dialog",
            "aria-modal": "true",
            "aria-label": activeAlt.value || "放大查看截图",
            tabindex: "-1",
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
                  ref: closeButtonRef,
                  type: "button",
                  class: "bower-lightbox-close",
                  "aria-label": "关闭大图预览",
                  onClick: () => close(),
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
