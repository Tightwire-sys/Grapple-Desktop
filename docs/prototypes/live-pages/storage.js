// PM reference for stage 88, fix 2. Runs before the page, in the sandboxed frame only. Checked in WebKit on the owner's page.
(function(){
  if (window.top === window) return;
  function store(){
    var data = new Map();
    var api = {
      getItem: function(k){ k = String(k); return data.has(k) ? data.get(k) : null; },
      setItem: function(k, v){ data.set(String(k), String(v)); },
      removeItem: function(k){ data.delete(String(k)); },
      clear: function(){ data.clear(); },
      key: function(i){ var k = Array.from(data.keys())[i]; return k === undefined ? null : k; }
    };
    return new Proxy(api, {
      get: function(t, k){ if (k === 'length') return data.size; if (typeof k === 'symbol' || k in t) return t[k]; return data.has(k) ? data.get(k) : undefined; },
      set: function(t, k, v){ data.set(String(k), String(v)); return true; },
      has: function(t, k){ return k in t || data.has(k); },
      deleteProperty: function(t, k){ data.delete(k); return true; },
      ownKeys: function(){ return Array.from(data.keys()); },
      getOwnPropertyDescriptor: function(t, k){ return data.has(k) ? { value: data.get(k), writable: true, enumerable: true, configurable: true } : undefined; }
    });
  }
  ['localStorage', 'sessionStorage'].forEach(function(name){
    var value = store();
    try { Object.defineProperty(window, name, { get: function(){ return value; }, configurable: true }); } catch (e) {}
  });
})();
