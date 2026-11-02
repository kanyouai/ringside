// Loaded in <head> (not a module) so the saved theme applies before first paint.
try { const t = localStorage.getItem('kd-theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* private mode */ }
