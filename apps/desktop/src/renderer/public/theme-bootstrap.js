(() => {
  try {
    const stored = localStorage.getItem("bower:theme") || localStorage.getItem("bower-theme");
    const theme = stored === "dark" || stored === "light" ? stored : "dark";
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    root.style.backgroundColor = theme === "dark" ? "#09090B" : "#F8F5EF";
  } catch {
    const root = document.documentElement;
    root.classList.add("dark");
    root.dataset.theme = "dark";
    root.style.colorScheme = "dark";
    root.style.backgroundColor = "#09090B";
  }
})();
