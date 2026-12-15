<script lang="ts">
import { withBase } from "vitepress";
import DefaultTheme from "vitepress/theme";
import { defineComponent, h } from "vue";
import BowerLightbox from "./BowerLightbox.vue";

export default defineComponent({
  name: "BowerLayout",
  setup() {
    const renderHeroStage = () =>
      h("section", { class: "bower-hero-stage" }, [
        h("div", { class: "bower-hero-showcase" }, [
          h(
            "button",
            {
              type: "button",
              class: "bower-shot-trigger bower-shot bower-shot-dark",
              "data-bower-lightbox-trigger": "",
              "aria-label": "放大查看截图：Bower 暗色摄影棚主工作台：顶置审美名片与多格式灵感画廊",
            },
            [
              h("img", {
                src: withBase("/screenshots/hero-gallery-dark.png"),
                alt: "Bower 暗色摄影棚主工作台：顶置审美名片与多格式灵感画廊",
              }),
            ],
          ),
          h(
            "button",
            {
              type: "button",
              class: "bower-shot-trigger bower-shot bower-shot-light",
              "data-bower-lightbox-trigger": "",
              "aria-label": "放大查看截图：Bower 浅色画廊主工作台：暖纸编辑风格与高留白画廊",
            },
            [
              h("img", {
                src: withBase("/screenshots/hero-gallery-light.png"),
                alt: "Bower 浅色画廊主工作台：暖纸编辑风格与高留白画廊",
              }),
            ],
          ),
          h(
            "p",
            { class: "bower-shot-caption" },
            "默认打开即进入零色偏「摄影棚暗色」，一键切换至温润「浅色画廊」——点击右上角主题开关即可实时预览双色气质。",
          ),
        ]),
      ]);

    return () => [
      h(DefaultTheme.Layout, null, {
        "home-hero-after": renderHeroStage,
      }),
      h(BowerLightbox),
    ];
  },
});
</script>
