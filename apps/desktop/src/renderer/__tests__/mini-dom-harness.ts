import * as React from "react";
import { createRoot, type Root } from "react-dom/client";

export class MiniNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly ownerDocument: MiniDocument | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  private readonly listeners = new Map<string, Set<(event: MiniDispatchEvent) => void>>();

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  contains(other: unknown): boolean {
    let cur = other as MiniNode | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode ?? null;
    }
    return false;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, before: MiniNode | null): T {
    if (!before) {
      return this.appendChild(child);
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    const idx = this.childNodes.indexOf(before);
    child.parentNode = this;
    if (idx === -1) {
      this.childNodes.push(child);
    } else {
      this.childNodes.splice(idx, 0, child);
    }
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  addEventListener(
    type: string,
    listener: (event: MiniDispatchEvent) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const key = `${type}:${capture ? "cap" : "bub"}`;
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: string,
    listener: (event: MiniDispatchEvent) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const key = `${type}:${capture ? "cap" : "bub"}`;
    this.listeners.get(key)?.delete(listener);
  }

  dispatchEvent(event: MiniDispatchEvent): boolean {
    event.target = this;
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      const node = path[i];
      if (!node) continue;
      event.currentTarget = node;
      for (const fn of node.listeners.get(`${event.type}:cap`) ?? []) {
        fn(event);
      }
    }
    for (let i = 0; i < path.length; i += 1) {
      const node = path[i];
      if (!node) continue;
      event.currentTarget = node;
      for (const fn of node.listeners.get(`${event.type}:bub`) ?? []) {
        fn(event);
      }
      if (!event.bubbles) {
        break;
      }
    }
    return !event.defaultPrevented;
  }
}

export interface MiniDispatchEvent {
  type: string;
  bubbles?: boolean;
  cancelable?: boolean;
  defaultPrevented?: boolean;
  relatedTarget?: unknown;
  target?: unknown;
  currentTarget?: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export class MiniText extends MiniNode {
  nodeValue: string;

  constructor(text: string, ownerDocument: MiniDocument) {
    super(3, "#text", ownerDocument);
    this.nodeValue = text;
  }

  get textContent(): string {
    return this.nodeValue;
  }

  set textContent(value: string) {
    this.nodeValue = String(value);
  }
}

export class MiniElement extends MiniNode {
  readonly tagName: string;
  readonly namespaceURI = "http://www.w3.org/1999/xhtml";
  private readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = Object.assign(Object.create(null), {
    setProperty(this: Record<string, string>, name: string, value: string) {
      this[name] = String(value);
    },
    removeProperty(this: Record<string, string>, name: string) {
      const previous = this[name] ?? "";
      delete this[name];
      return previous;
    },
    getPropertyValue(this: Record<string, string>, name: string) {
      return this[name] ?? "";
    },
  });
  readonly srcHistory: string[] = [];
  readonly dataset: Record<string, string> = {};
  private _value = "";
  private _defaultValue = "";
  private _dirtyValue = false;
  scrollTop = 0;
  scrollLeft = 0;
  scrollHeight = 0;
  clientWidth = 0;
  clientHeight = 0;
  offsetLeft = 0;
  offsetTop = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  paused = true;
  selected = false;
  defaultSelected = false;
  disabled = false;

  get classList(): {
    contains: (token: string) => boolean;
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
  } {
    const read = () => new Set(this.className.split(/\s+/).filter(Boolean));
    const write = (set: Set<string>) => {
      this.className = [...set].join(" ");
    };
    return {
      contains: (token) => read().has(token),
      add: (...tokens) => {
        const set = read();
        for (const token of tokens) set.add(token);
        write(set);
      },
      remove: (...tokens) => {
        const set = read();
        for (const token of tokens) set.delete(token);
        write(set);
      },
      toggle: (token, force) => {
        const set = read();
        const next = force === undefined ? !set.has(token) : force;
        if (next) set.add(token);
        else set.delete(token);
        write(set);
        return next;
      },
    };
  }

  pause(): void {
    this.paused = true;
  }

  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }

  load(): void {}

  showModal(): void {}

  close(): void {}

  focus(): void {}

  scrollIntoView(): void {}

  get defaultValue(): string {
    return this._defaultValue;
  }

  set defaultValue(next: string) {
    this._defaultValue = String(next);
    if (!this._dirtyValue) {
      this._value = this._defaultValue;
    }
  }

  get value(): string {
    return this._value;
  }

  set value(next: string) {
    this._dirtyValue = true;
    this._value = String(next);
  }

  attachEvent(_type: string, _listener: unknown): void {}

  detachEvent(_type: string, _listener: unknown): void {}

  constructor(tag: string, ownerDocument: MiniDocument) {
    super(1, tag.toUpperCase(), ownerDocument);
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "src") {
      this.srcHistory.push(str);
    }
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  removeAttributeNS(_ns: string | null, name: string): void {
    this.removeAttribute(name);
  }

  get src(): string {
    return this.attrs.get("src") ?? "";
  }

  set src(value: string) {
    this.setAttribute("src", value);
  }

  get className(): string {
    return this.attrs.get("class") ?? "";
  }

  set className(value: string) {
    this.setAttribute("class", value);
  }

  get textContent(): string {
    return this.childNodes
      .map((child) => {
        if (child instanceof MiniText || child instanceof MiniElement) {
          return child.textContent;
        }
        return "";
      })
      .join("");
  }

  set textContent(value: string) {
    if (!this.ownerDocument) {
      this.childNodes = [];
      return;
    }
    this.childNodes = value ? [new MiniText(String(value), this.ownerDocument)] : [];
  }

  get options(): MiniElement[] {
    const result: MiniElement[] = [];
    const visit = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (child.tagName === "OPTION") {
            result.push(child);
          }
          visit(child);
        }
      }
    };
    visit(this);
    return result;
  }

  get children(): MiniElement[] {
    return this.childNodes.filter((child): child is MiniElement => child instanceof MiniElement);
  }

  matches(selector: string): boolean {
    const parts = selector
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    for (const part of parts) {
      if (part.startsWith(".")) {
        if (this.className.split(/\s+/).includes(part.slice(1))) return true;
        continue;
      }
      if (part.startsWith("[")) {
        const eq = part.indexOf("=");
        if (eq > 1) {
          const attrName = part.slice(1, eq).trim();
          const attrVal = part
            .slice(eq + 1, part.length - 1)
            .trim()
            .replace(/^["']|["']$/g, "");
          if (this.getAttribute(attrName) === attrVal) return true;
        } else {
          const attrName = part.slice(1, part.length - 1).trim();
          if (this.hasAttribute(attrName)) return true;
        }
        continue;
      }
      if (part.includes("*") || part.includes(">") || part.includes(" ")) continue;
      if (this.tagName.toLowerCase() === part.toLowerCase()) return true;
    }
    return false;
  }

  closest(selector: string): MiniElement | null {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement && cur.matches(selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    return findMiniElements(this, (el) => el !== this && el.matches(selector));
  }

  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getBoundingClientRect(): {
    x: number;
    y: number;
    width: number;
    height: number;
    top: number;
    left: number;
    right: number;
    bottom: number;
    toJSON: () => Record<string, number>;
  } {
    const rect = {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      toJSON: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }),
    };
    return rect;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  click(): void {
    this.dispatchEvent(createMiniDispatchEvent("click", { bubbles: true }));
  }
}

export class MiniIFrameElement extends MiniElement {
  readonly contentWindow: Record<string, unknown> = {};

  constructor(ownerDocument: MiniDocument) {
    super("iframe", ownerDocument);
  }
}

export class MiniShadowRoot extends MiniNode {}

export class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement;
  readonly body: MiniElement;
  defaultView: Record<string, unknown> | null = null;
  activeElement: MiniElement;

  constructor() {
    super(9, "#document", null);
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.activeElement = this.body;
  }

  createElement(tag: string): MiniElement {
    return tag.toLowerCase() === "iframe"
      ? new MiniIFrameElement(this)
      : new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniElement {
    return this.createElement(tag);
  }

  createTextNode(text: string): MiniText {
    return new MiniText(String(text), this);
  }

  createComment(text: string): MiniNode {
    return new MiniNode(8, `#comment:${text}`, this);
  }
}

export interface MiniDomSession {
  doc: MiniDocument;
  container: MiniElement;
  mount: (element: React.ReactNode) => void;
  unmount: () => void;
  restore: () => void;
}

export function findMiniElements(
  root: MiniNode,
  predicate: (el: MiniElement) => boolean,
): MiniElement[] {
  const matches: MiniElement[] = [];
  const visit = (node: MiniNode) => {
    if (node instanceof MiniElement && predicate(node)) {
      matches.push(node);
    }
    for (const child of node.childNodes) {
      visit(child);
    }
  };
  visit(root);
  return matches;
}

export function createMiniDispatchEvent(
  type: string,
  extra: Partial<MiniDispatchEvent> = {},
): MiniDispatchEvent {
  const evt: MiniDispatchEvent = {
    type,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    preventDefault() {
      evt.defaultPrevented = true;
    },
    stopPropagation() {},
    ...extra,
  };
  return evt;
}

export function setupMiniDom(): MiniDomSession {
  const g = globalThis as Record<string, unknown>;
  const savedKeys = [
    "IS_REACT_ACT_ENVIRONMENT",
    "window",
    "document",
    "Node",
    "Element",
    "HTMLElement",
    "HTMLIFrameElement",
    "ShadowRoot",
    "localStorage",
    "sessionStorage",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "matchMedia",
    "getComputedStyle",
  ] as const;
  const previous = new Map<string, { existed: boolean; value: unknown }>();
  for (const key of savedKeys) {
    previous.set(key, { existed: Object.hasOwn(g, key), value: g[key] });
  }

  const createStorage = () => {
    const store = new Map<string, string>();
    return {
      get length() {
        return store.size;
      },
      key: (index: number) => [...store.keys()][index] ?? null,
      getItem: (key: string) => store.get(String(key)) ?? null,
      setItem: (key: string, value: string) => {
        store.set(String(key), String(value));
      },
      removeItem: (key: string) => {
        store.delete(String(key));
      },
      clear: () => {
        store.clear();
      },
    };
  };
  const localStorage = createStorage();
  const sessionStorage = createStorage();
  const doc = new MiniDocument();
  const win: Record<string, unknown> = {
    document: doc,
    navigator: { userAgent: "node", platform: "Win32", onLine: true },
    location: { search: "", hash: "", href: "http://localhost/", pathname: "/" },
    localStorage,
    sessionStorage,
    addEventListener: (
      type: string,
      fn: (event: MiniDispatchEvent) => void,
      opts?: boolean | { capture?: boolean },
    ) => doc.addEventListener(type, fn, opts),
    removeEventListener: (
      type: string,
      fn: (event: MiniDispatchEvent) => void,
      opts?: boolean | { capture?: boolean },
    ) => doc.removeEventListener(type, fn, opts),
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    requestAnimationFrame: (cb: (time: number) => void) =>
      globalThis.setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    matchMedia: () => ({
      matches: false,
      media: "",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
    getComputedStyle: () => ({
      getPropertyValue: () => "",
      setProperty: () => undefined,
    }),
    Node: MiniNode,
    Element: MiniElement,
    HTMLElement: MiniElement,
    HTMLIFrameElement: MiniIFrameElement,
    ShadowRoot: MiniShadowRoot,
  };
  doc.defaultView = win;

  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.window = win;
  g.document = doc;
  g.Node = MiniNode;
  g.Element = MiniElement;
  g.HTMLElement = MiniElement;
  g.HTMLIFrameElement = MiniIFrameElement;
  g.ShadowRoot = MiniShadowRoot;
  g.localStorage = localStorage;
  g.sessionStorage = sessionStorage;
  g.requestAnimationFrame = win.requestAnimationFrame;
  g.cancelAnimationFrame = win.cancelAnimationFrame;
  g.matchMedia = win.matchMedia;
  g.getComputedStyle = win.getComputedStyle;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = createRoot(container as unknown as HTMLElement);

  const act = (fn: () => void) => {
    React.act(fn);
  };

  return {
    doc,
    container,
    mount(element: React.ReactNode) {
      act(() => {
        root?.render(element);
      });
    },
    unmount() {
      act(() => {
        root?.unmount();
      });
      root = null;
    },
    restore() {
      if (root) {
        act(() => {
          root?.unmount();
        });
        root = null;
      }
      for (const key of savedKeys) {
        const entry = previous.get(key);
        if (!entry?.existed) {
          delete g[key];
        } else {
          g[key] = entry.value;
        }
      }
    },
  };
}
