# Bower 2.0 Design System

> Apple Studio Light & Pro Display Dark enterprise aesthetic for a Windows-first local design archive (`Windows 10/11`, `Ctrl+V` / `Ctrl+K` / `Space`) — powered by **Tailwind CSS v4**, **Radix UI**, **SmoothUI**, and **KokonutUI**.

---

## Design Philosophy

Bower 2.0 replaces editorial-web chrome with a crisp, disciplined **Apple Studio** enterprise workspace designed first for Windows 10/11 desktop workflows:
- **Clarity & Deference**: Subtle `#F5F5F7` / `#0A0A0C` studio canvases let uploaded visual references breathe edge-to-edge on elevated `#FFFFFF` / `#141417` cards, while modals and command dialogs use solid `bg-card` surfaces so underlying text never bleeds through.
- **Restrained Enterprise Motion**: Powered by `motion/react` and CSS transitions, UI state changes stay crisp (`150ms–180ms` fades/transitions and tight high-damping `stiffness: 500, damping: 40` segmented control indicators) — avoiding cursor-chasing buttons, blur transitions, infinite idle pulsing rings, layout flying, or card hover bounces.
- **Zero-Friction AI Ergonomics**: Built-in `CopyPromptButton` variants (`prompt`, `claude`, `codex`, `compact`), a compact header `DynamicIsland` capsule with floating popover details, `Ctrl + K` Spotlight Command Palette, and `Space`-bar `QuickLookModal`.

---

## 1. Color System & Theme Switching

Theme state is controlled via the `.dark` class on `<html>` (`@custom-variant dark (&:where(.dark, .dark *));` in `apps/web/app/globals.css`), initialized before first paint in `apps/web/app/layout.tsx` using `localStorage` key **`bower-theme`** (`"light"` | `"dark"`), with system `prefers-color-scheme` fallback.

### Apple Studio Light (`:root`) & Pro Display Dark (`.dark`)

| CSS Variable / Tailwind Token | Light (`:root`) | Dark (`.dark`) | Usage |
|---|---|---|---|
| `--background` (`bg-background`) | `#F5F5F7` | `#0A0A0C` | Main studio canvas |
| `--foreground` (`text-foreground`) | `#1D1D1F` | `#F5F5F7` | Primary typography & ink |
| `--card` (`bg-card`) | `#FFFFFF` | `#141417` | Elevated cards & panels |
| `--popover` (`bg-popover`) | `#FFFFFF` | `#1C1C20` | Dropdowns, menus, overlays |
| `--surface` (`bg-surface`) | `#FAFAFC` | `#111114` | Subtle recessed wells |
| `--surface-elevated` | `#FFFFFF` | `#1C1C20` | Active segmented pills, raised controls |
| `--surface-high` | `#EBEBF0` | `#242429` | Nested interactive chips |
| `--primary` (`bg-primary`, `text-primary`) | `#0071E3` | `#2997FF` | Apple Blue interactive accent |
| `--primary-foreground` | `#FFFFFF` | `#FFFFFF` | Text on primary accent |
| `--primary-light` | `rgba(0, 113, 227, 0.09)` | `rgba(41, 151, 255, 0.14)` | Selection & soft blue tint |
| `--secondary` (`bg-secondary`) | `#E8E8ED` | `#1E1E22` | Secondary pills & surfaces |
| `--muted` (`bg-muted`) | `#ECECF0` | `#1C1C20` | Segmented tracks & subtle fills |
| `--muted-foreground` | `#6E6E73` | `#98989D` | Secondary / metadata labels |
| `--accent` (`bg-accent`) | `#E8E8ED` | `#25252A` | Radix hover/focus surface tint |
| `--apple-blue` | `#0071E3` | `#2997FF` | Direct Apple blue token |
| `--apple-indigo` | `#5856D6` | `#5E5CE6` | Extension / AI highlight accent |
| `--apple-teal` | `#32ADE6` | `#64D2FF` | Analyzing waveform & ring sheen |
| `--border` (`border-border`) | `rgba(0, 0, 0, 0.08)` | `rgba(255, 255, 255, 0.10)` | Hairline borders |
| `--border-strong` | `rgba(0, 0, 0, 0.14)` | `rgba(255, 255, 255, 0.18)` | Hover & modal borders |
| `--ring` (`ring-ring`) | `rgba(0, 113, 227, 0.35)` | `rgba(41, 151, 255, 0.42)` | Focus ring glow |
| `--success` | `#34C759` | `#30D158` | Copy confirmations, completed state |
| `--warning` | `#FF9F0A` | `#FFD60A` | Theme / caution indicators |
| `--destructive` | `#FF3B30` | `#FF453A` | Error / destructive actions |

---

## 2. Typography

Native Windows 11 & Apple UI system font stacks are mapped directly in `apps/web/app/globals.css` (`@theme inline`) with **zero external font downloads**, keeping `next build` and offline Windows desktop packaging 100% deterministic:

| Token | Font Stack | Role |
|---|---|---|
| `--font-display` / `--font-headline` | `"Segoe UI Variable Display", "PingFang SC", "Microsoft YaHei UI", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif` | Page titles, modal headers, display callouts |
| `--font-sans` / `--font-body` / `--font-label` | `"Segoe UI Variable Text", "Segoe UI Variable Display", "PingFang SC", "Microsoft YaHei UI", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif` | Body text, controls, inspector copy, pills, navigation |
| `--font-mono` | `"Cascadia Mono", "SF Mono", "Consolas", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace` | Hex color swatches, keyboard shortcuts, reverse prompts |

Font smoothing (`-webkit-font-smoothing: antialiased`) and optical OpenType features (`cv02`, `cv03`, `cv04`, `cv11`) are enabled globally.

---

## 3. Surfaces, Overflow Containment & Motion Utilities

Defined in `apps/web/app/globals.css` and `apps/web/components/ui/dialog.tsx`:

- **Solid Modal & Overlay Surfaces (`bg-card`)**: `DialogContent`, `CommandPalette`, and inspector dialogs use opaque `bg-card` with `border-border-strong`, `rounded-2xl`, and `shadow-2xl` so underlying archive text stays masked cleanly.
- **Flex-Column Overflow Containment (`min-w-0`)**: `DialogContent` uses `flex flex-col min-w-0 w-[calc(100vw-2rem)] max-w-[540px] max-h-[calc(100vh-3rem)] overflow-y-auto overflow-x-hidden` (instead of CSS `grid`, whose implicit track sizing expands to unbreakable path strings). Child wrappers use `min-w-0 w-full overflow-hidden` and `truncate` so long file paths and URLs never clip action buttons.
- **Enterprise Layout Bounds**: Docked `220px` left sidebar (`lg:flex`), `h-14` sticky header (`bg-background/92 backdrop-blur-md`), `max-w-[1600px]` workspace content container, and docked `360px`/`380px` Inspector Drawer.
- **`.apple-glass`** / **`.apple-glass-dark`**: Frosted utility classes (`backdrop-filter: saturate(180%) blur(20px)`) reserved for subtle chrome (such as Quick Look HUD overlays) rather than form/settings modals.
- **`.apple-ring`**: Focus-visible 3 px Apple blue halo (`box-shadow: 0 0 0 3px var(--ring)`).
- **`.apple-shadow-card`** / **`shadow-card`**, **`.apple-shadow-float`** / **`shadow-float`**, **`.apple-shadow-elevated`** / **`shadow-elevated`**: Ambient multi-layer elevation tokens.
- **Reduced Motion**: `@media (prefers-reduced-motion: reduce)` collapses CSS transitions/animations, while React motion primitives inspect `useReducedMotion()`.

---

## 4. SmoothUI & KokonutUI Component Primitives

### SmoothUI (`apps/web/components/smoothui/`)

| File | Exported Symbols | Purpose |
|---|---|---|
| `dynamic-island.tsx` | `DynamicIsland`, `DynamicIslandState`, `DynamicIslandStatus`, `DynamicIslandProps` | Compact top-bar status pill (`h-8 max-w-[320px]`, states: `idle`, `uploading`, `analyzing`, `copied`, `extension`, `error`) with static status dot, `Ctrl+K` hint, and an `absolute` floating popover (`w-[min(22rem,calc(100vw-2rem))]`) so header height never shifts |
| `magnetic-button.tsx` | `MagneticButton`, `MagneticButtonProps`, `MagneticButtonVariant`, `MagneticButtonSize` | Restrained enterprise button (`rounded-xl`, `min-w-0`, `transition-colors duration-150 active:scale-[0.99]`) preserving `MagneticButtonProps` compatibility without cursor-chasing translation |
| `copy-prompt-button.tsx` | `CopyPromptButton`, `formatPromptForVariant`, `CopyPromptVariant`, `CopyPromptData`, `CopyPromptButtonProps` | DesignBookmark-inspired copy button (`prompt`, `claude`, `codex`, `compact`) with structured Markdown formatting and crisp `Copy` ↔ `Check` feedback |
| `segmented-control.tsx` | `SegmentedControl`, `SegmentedControlOption`, `SegmentedControlProps` | Generic `<SegmentedControl<T>>` with tight shared `layoutId` pill transition (`stiffness: 500, damping: 40`) and accessible `radiogroup` semantics |
| `quick-look-modal.tsx` | `QuickLookModal`, `QuickLookItem`, `QuickLookLabels`, `QuickLookModalProps` | `Space`-bar Quick Look lightbox with zoom toggle, `ArrowLeft`/`ArrowRight`/`Escape` navigation, clickable hex color copy pills, and prompt copy actions |
| `command-palette.tsx` | `CommandPalette`, `getBowerTheme`, `setBowerTheme`, `toggleBowerTheme`, `CommandPaletteProps`, `CommandPaletteInspiration`, `CommandPaletteBoard`, `CommandPaletteLabels` | `Ctrl + K` (macOS `⌘K`) solid `bg-card` Spotlight overlay (`140ms` fade/scale) searching inspirations, boards, colors, navigation routes (`/inspirations`, `?view=collections`, `?view=timeline`, `/settings`), paste upload, theme toggle, and extension installer |

### KokonutUI (`apps/web/components/kokonutui/`)

| File | Exported Symbols | Purpose |
|---|---|---|
| `file-dropzone.tsx` | `FileDropzone`, `FileDropzoneProps`, `FileDropzoneLabels` | Drag-and-drop and clipboard paste dropzone with `150ms–180ms` state transitions, MIME/size validation, memory-safe preview card, file metadata pill, and clear/replace controls |
| `ai-status-ring.tsx` | `AiStatusRing`, `AiAnalysisStatus`, `AiStatusRingProps` | SVG Activity Ring (`idle`, `processing`, `completed`, `failed`) with crisp progress arc and structured `#tag` pill reveal |

---

## 5. Key Frontend Dependencies

| Package | Version | Role |
|---|---|---|
| `motion` | `^14.14.0` | Spring physics, `layoutId` shared transitions, `AnimatePresence`, `useReducedMotion` (`import from "motion/react"`) |
| `tailwindcss` | `^4.2.2` | CSS-first `@theme inline` & `.dark` custom variant |
| `lucide-react` | `^1.7.0` | Crisp stroke iconography |
| `radix-ui` | `^1.4.3` | Accessible dialog, dropdown, select, and tooltip primitives |
