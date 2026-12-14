// First-paint theme bootstrap loaded from 'self' to preserve strict CSP without FOUC.
// Default light theme locks to Direction A (Gallery Light, #F8F5EF); dark mode locks to Direction B (Optical Darkroom, #111112).
(() => {
  try {
    const stored = localStorage.getItem("bower:theme") || localStorage.getItem("bower-theme");
    const theme = stored === "dark" || stored === "light" ? stored : "light";
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    root.style.backgroundColor = theme === "dark" ? "#111112" : "#F8F5EF";
  } catch {
    const root = document.documentElement;
    root.classList.remove("dark");
    root.dataset.theme = "light";
    root.style.colorScheme = "light";
    root.style.backgroundColor = "#F8F5EF";
  }
})();
