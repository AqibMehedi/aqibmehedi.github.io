/* Auto-generated static compatibility shim for GitHub Pages */
(function () {
  var STATIC_FILES = {
    "/api/blog/data": "/static-api/blog-data.json",
    "/api/settings/form-options": "/static-api/form-options.json",
    "/api/settings/whatsapp": "/static-api/whatsapp.json",
    "/api/chatbot/settings": "/static-api/chatbot-settings.json",
    "/api/settings/music-stream": "/static-api/theme-music.bin"
  };
  var FORMSPREE_URL = "";
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (!origFetch) return;

  function jsonResponse(obj, status) {
    return Promise.resolve(
      new Response(JSON.stringify(obj), {
        status: status || 200,
        headers: { "Content-Type": "application/json" }
      })
    );
  }

  window.fetch = function (input, init) {
    var urlStr = typeof input === "string" ? input : (input && input.url) || "";
    var pathname = urlStr;
    try {
      pathname = new URL(urlStr, window.location.origin).pathname;
    } catch (e) {}

    if (Object.prototype.hasOwnProperty.call(STATIC_FILES, pathname)) {
      return origFetch(STATIC_FILES[pathname], { method: "GET" });
    }

    if (pathname === "/api/contact") {
      if (FORMSPREE_URL && init && init.body) {
        return origFetch(FORMSPREE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          body: init.body
        });
      }
      try {
        var payload = init && init.body ? JSON.parse(init.body) : {};
        var subject = encodeURIComponent("Portfolio Inquiry: " + (payload.service || "General"));
        var body = encodeURIComponent(
          "Name: " + (payload.name || "") + "\nEmail: " + (payload.email || "") +
          "\nBudget: " + (payload.budget || "") + "\n\n" + (payload.message || "")
        );
        window.open("mailto:aqibcareer007@gmail.com?subject=" + subject + "&body=" + body, "_blank");
      } catch (e) {}
      return jsonResponse({ success: true, mode: "static-mailto-fallback" }, 200);
    }

    if (pathname === "/api/chatbot/chat") {
      return jsonResponse({
        reply: "This site is running in static GitHub Pages mode. For real-time AI chat or project inquiries, please message Aqib directly on WhatsApp (+8801777818880) or use the Contact section below."
      }, 200);
    }

    if (pathname === "/api/chatbot/resume") {
      return jsonResponse({ messages: [], sessionId: null }, 200);
    }

    if (pathname === "/api/chatbot/ip") {
      return jsonResponse({ ip: "static-visitor" }, 200);
    }

    if (pathname === "/api/customer/me") {
      return jsonResponse({ user: null }, 200);
    }

    if (pathname === "/api/security/vpn-check" || pathname === "/api/security/block-vpn") {
      return jsonResponse({ isVpn: false, blocked: false, allowed: true }, 200);
    }

    if (pathname.indexOf("/api/track") === 0 || pathname.indexOf("/cdn-cgi/") === 0) {
      return jsonResponse({ ok: true }, 200);
    }

    if (
      (pathname.indexOf("/admin") === 0 || pathname.indexOf("/auth") === 0 || pathname.indexOf("/my-portal") === 0) &&
      urlStr.indexOf("_rsc=") !== -1
    ) {
      return new Response("", { status: 200, headers: { "Content-Type": "text/plain" } });
    }

    if (pathname.indexOf("/api/") === 0) {
      return jsonResponse({ ok: false, staticArchive: true }, 200);
    }

    return origFetch(input, init);
  };
})();
