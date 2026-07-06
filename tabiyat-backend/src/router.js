// A tiny Express-style router built on Node's http module.
// Supports route params (":id"), an array of middleware/handlers per route,
// router.mount(prefix, subRouter) for grouping, and stops the handler chain
// as soon as a handler writes a response.

class Router {
  constructor() {
    this.routes = []; // { method, path, handlers }
  }

  _add(method, rawPath, handlers) {
    this.routes.push({ method, path: rawPath, handlers });
  }

  get(path, ...handlers) { this._add('GET', path, handlers); }
  post(path, ...handlers) { this._add('POST', path, handlers); }
  put(path, ...handlers) { this._add('PUT', path, handlers); }
  delete(path, ...handlers) { this._add('DELETE', path, handlers); }

  // Merge another router's routes under a prefix, e.g. mount('/api/orders', ordersRouter)
  mount(prefix, router) {
    for (const r of router.routes) {
      const combined = r.path === '/' ? (prefix || '/') : `${prefix}${r.path}`;
      this.routes.push({ method: r.method, path: combined, handlers: r.handlers });
    }
  }

  _compile(path) {
    const paramNames = [];
    const pattern = path
      .split('/')
      .map((segment) => {
        if (segment.startsWith(':')) {
          paramNames.push(segment.slice(1));
          return '([^/]+)';
        }
        return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    return { regex: new RegExp(`^${pattern}$`), paramNames };
  }

  async handle(req, res) {
    for (const route of this.routes) {
      if (route.method !== req.method) continue;
      if (!route._compiled) route._compiled = this._compile(route.path);
      const { regex, paramNames } = route._compiled;
      const match = regex.exec(req.pathname);
      if (!match) continue;
      const params = {};
      paramNames.forEach((name, i) => { params[name] = decodeURIComponent(match[i + 1]); });
      req.params = params;
      for (const handler of route.handlers) {
        // eslint-disable-next-line no-await-in-loop
        await handler(req, res);
        if (res.writableEnded) return true;
      }
      return true;
    }
    return false;
  }
}

module.exports = { Router };
