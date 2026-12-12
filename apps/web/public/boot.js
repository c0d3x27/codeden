// Runs before the first paint (a plain script: the UI's CSP allows no inline ones). It applies
// the theme saved in this browser (`stores/theme.ts`, dark by default), so the loading screen
// and then the app open in it instead of flashing the other one.
(() => {
  let preference = "dark";
  try {
    preference = JSON.parse(localStorage.getItem("codeden.theme") || "null")?.state?.preference;
  } catch (_) {
    // No storage (a private window): dark, the default.
  }
  const dark =
    preference === "light"
      ? false
      : preference === "system"
        ? !matchMedia("(prefers-color-scheme: light)").matches
        : true;
  document.documentElement.classList.toggle("dark", dark);
})();
