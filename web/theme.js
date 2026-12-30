// Darstellung vor dem ersten Zeichnen setzen (kein Aufblitzen)
(function () {
  var m = "auto";
  try { m = localStorage.getItem("pvlive-theme") || "auto"; } catch (e) {}
  var mq = window.matchMedia("(prefers-color-scheme: light)");
  window.wpTheme = {
    mode: m,
    apply: function () {
      var t = this.mode === "auto" ? (mq.matches ? "light" : "dark") : this.mode;
      document.documentElement.setAttribute("data-theme", t);
      document.documentElement.setAttribute("data-mode", this.mode);
      return t;
    },
    set: function (mode) {
      this.mode = mode;
      try { localStorage.setItem("pvlive-theme", mode); } catch (e) {}
      var t = this.apply();
      document.dispatchEvent(new CustomEvent("wp-theme", { detail: t }));
    },
  };
  window.wpTheme.apply();
  mq.addEventListener("change", function () { if (window.wpTheme.mode === "auto") window.wpTheme.set("auto"); });
})();
