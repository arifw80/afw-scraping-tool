/**
 * AFW Scraping Tool - MAIN World Page Interceptor.
 * Passively captures:
 * - fetch() and XMLHttpRequest calls (GraphQL queries, X-Secret-Token, X-CSRF-Token, JSON responses)
 * - Forced new-tab window.open() URLs
 * - Registered WebMCP tools (navigator.modelContext)
 */
(function () {
  if (window.__AFW_INTERCEPTOR_INSTALLED__) return;
  window.__AFW_INTERCEPTOR_INSTALLED__ = true;

  const MAX_BODY_PREVIEW = 50000;

  function emit(type, payload) {
    try {
      window.postMessage({ __afw: true, type, payload, ts: Date.now() }, '*');
    } catch {
      // ignore postMessage errors
    }
  }

  function normalizeHeaders(headers) {
    const out = {};
    if (!headers) return out;
    if (headers instanceof Headers) {
      headers.forEach((v, k) => { out[k] = v; });
    } else if (Array.isArray(headers)) {
      for (const [k, v] of headers) out[k] = v;
    } else if (typeof headers === 'object') {
      for (const [k, v] of Object.entries(headers)) out[k] = String(v);
    }
    return out;
  }

  function detectTokens(headers) {
    const tokens = {};
    for (const [k, v] of Object.entries(headers || {})) {
      if (/token|csrf|secret|auth|api[-_]?key/i.test(k)) {
        tokens[k] = v;
      }
    }
    return tokens;
  }

  // 1. Intercept window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (input, init = {}) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const method = (init.method || (input && input.method) || 'GET').toUpperCase();
      const reqHeaders = normalizeHeaders(init.headers || (input && input.headers));
      const reqBody = typeof init.body === 'string' ? init.body.slice(0, 4000) : null;
      const isGraphQL = /graphql/i.test(url) || (reqBody && /"query"\s*:/.test(reqBody));

      const response = await origFetch.apply(this, arguments);

      try {
        const clone = response.clone();
        const contentType = clone.headers.get('content-type') || '';
        const respHeaders = normalizeHeaders(clone.headers);
        if (/json|graphql|text/i.test(contentType) || isGraphQL) {
          clone.text().then((text) => {
            let parsedJson = null;
            if (/json/i.test(contentType) || text.trim().startsWith('{') || text.trim().startsWith('[')) {
              try { parsedJson = JSON.parse(text); } catch {}
            }
            emit('NETWORK_CAPTURE', {
              transport: 'fetch',
              url: response.url || url,
              method,
              status: response.status,
              contentType,
              isGraphQL,
              requestHeaders: reqHeaders,
              responseHeaders: respHeaders,
              tokens: detectTokens(reqHeaders),
              requestBody: reqBody,
              responsePreview: text.slice(0, MAX_BODY_PREVIEW),
              json: parsedJson,
            });
          }).catch(() => {});
        }
      } catch {
        // ignore clone errors on opaque responses
      }

      return response;
    };
  }

  // 2. Intercept XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__afwMeta = { method: String(method || 'GET').toUpperCase(), url: String(url || ''), headers: {} };
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this.__afwMeta) {
      this.__afwMeta.headers[name] = String(value);
    }
    return origSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    const meta = this.__afwMeta || { method: 'GET', url: '', headers: {} };
    const reqBody = typeof body === 'string' ? body.slice(0, 4000) : null;
    this.addEventListener('load', () => {
      try {
        const contentType = this.getResponseHeader('content-type') || '';
        const text = typeof this.responseText === 'string' ? this.responseText : '';
        let parsedJson = null;
        if (/json/i.test(contentType) || text.trim().startsWith('{') || text.trim().startsWith('[')) {
          try { parsedJson = JSON.parse(text); } catch {}
        }
        emit('NETWORK_CAPTURE', {
          transport: 'xhr',
          url: this.responseURL || meta.url,
          method: meta.method,
          status: this.status,
          contentType,
          isGraphQL: /graphql/i.test(meta.url) || (reqBody && /"query"\s*:/.test(reqBody)),
          requestHeaders: meta.headers,
          tokens: detectTokens(meta.headers),
          requestBody: reqBody,
          responsePreview: text.slice(0, MAX_BODY_PREVIEW),
          json: parsedJson,
        });
      } catch {
        // ignore
      }
    });
    return origSend.apply(this, arguments);
  };

  // 3. Intercept window.open (Forced New Tab Links)
  const origWindowOpen = window.open;
  window.open = function (url, target, features) {
    emit('FORCED_NEW_TAB', { url: String(url || ''), target: target || '_blank', features: features || '' });
    return origWindowOpen.apply(this, arguments);
  };

  // 4. WebMCP tools: wrap registerTool on document.modelContext / navigator.modelContext
  const webMcpTools = [];
  let webMcpSupported = false;
  try {
    const mc = document.modelContext || navigator.modelContext || window.modelContext;
    if (mc) {
      webMcpSupported = true;
      if (typeof mc.registerTool === 'function') {
        const origRegister = mc.registerTool.bind(mc);
        mc.registerTool = function (tool) {
          try {
            webMcpTools.push({
              name: tool && tool.name,
              description: tool && tool.description,
              inputSchema: tool && tool.inputSchema ? tool.inputSchema : null,
            });
          } catch {}
          return origRegister(tool);
        };
      }
    }
  } catch {
    // ignore
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || !event.data.__afwQuery) return;
    if (event.data.__afwQuery === 'INSPECT_WEBMCP') {
      emit('WEBMCP_TOOLS', { supported: webMcpSupported, tools: webMcpTools.slice() });
    }
  });
})();
