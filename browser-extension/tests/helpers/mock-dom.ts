export class MockClassList {
  private readonly set = new Set<string>();
  constructor(private readonly syncAttr: (next: string) => void) {}

  add(...tokens: string[]) {
    for (const token of tokens) {
      if (token) {
        this.set.add(token);
      }
    }
    this.syncAttr(Array.from(this.set).join(" "));
  }

  remove(...tokens: string[]) {
    for (const token of tokens) {
      this.set.delete(token);
    }
    this.syncAttr(Array.from(this.set).join(" "));
  }

  contains(token: string) {
    return this.set.has(token);
  }

  setFromString(raw: string) {
    this.set.clear();
    for (const part of raw.split(/\s+/)) {
      if (part) {
        this.set.add(part);
      }
    }
  }
}

export class MockEvent {
  defaultPrevented = false;
  propagationStopped = false;
  isTrusted: boolean;
  target: unknown;
  relatedTarget: unknown = null;

  constructor(
    public readonly type: string,
    opts: { isTrusted?: boolean; target?: unknown; relatedTarget?: unknown } = {},
  ) {
    this.isTrusted = opts.isTrusted ?? false;
    this.target = opts.target ?? null;
    this.relatedTarget = opts.relatedTarget ?? null;
  }

  preventDefault() {
    this.defaultPrevented = true;
  }

  stopPropagation() {
    this.propagationStopped = true;
  }
}

export class MockElement {
  id = "";
  tagName: string;
  attributes = new Map<string, string>();
  children: MockElement[] = [];
  parentNode: MockElement | MockShadowRoot | null = null;
  shadowRoot: MockShadowRoot | null = null;
  style: Record<string, string> = {};
  value = "";
  href = "";
  hidden = false;
  disabled = false;
  focused = false;
  src = "";
  currentSrc = "";
  private text = "";
  private listeners = new Map<string, Array<(ev: MockEvent) => void>>();
  private rect = { top: 20, left: 20, right: 320, bottom: 220, width: 300, height: 200 };
  readonly classList: MockClassList;

  constructor(
    tagName: string,
    private readonly ownerDoc: MockDocument,
  ) {
    this.tagName = tagName.toUpperCase();
    this.classList = new MockClassList((val) => {
      if (val) {
        this.attributes.set("class", val);
      } else {
        this.attributes.delete("class");
      }
    });
  }

  get isConnected(): boolean {
    let cur: MockElement | MockShadowRoot | null = this;
    while (cur) {
      if (cur === this.ownerDoc.documentElement) {
        return true;
      }
      cur = cur instanceof MockShadowRoot ? cur.host : cur.parentNode;
    }
    return false;
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(val: string) {
    this.attributes.set("class", val);
    this.classList.setFromString(val);
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this.text;
    }
    return this.text + this.children.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    this.children = [];
    this.text = String(val ?? "");
  }

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  get innerHTML(): string {
    throw new Error("innerHTML access is forbidden in security-hardened DOM");
  }

  set innerHTML(_val: string) {
    throw new Error("innerHTML assignment is forbidden in security-hardened DOM");
  }

  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "id") {
      this.id = str;
    } else if (name === "href") {
      this.href = str;
    } else if (name === "class") {
      this.classList.setFromString(str);
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: MockElement): MockElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    this.children = this.children.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }

  contains(target: unknown): boolean {
    if (target === this) {
      return true;
    }
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
    }
    return false;
  }

  closest(selector: string): MockElement | null {
    const upper = selector.toUpperCase();
    let cur: MockElement | null = this;
    while (cur) {
      if (cur.tagName === upper) {
        return cur;
      }
      cur = cur.parentNode instanceof MockElement ? cur.parentNode : null;
    }
    return null;
  }

  setBoundingClientRect(rect: {
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  }) {
    this.rect = rect;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  focus() {
    this.focused = true;
    this.ownerDoc.activeElement = this;
  }

  addEventListener(type: string, fn: (ev: MockEvent) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  dispatchEvent(ev: MockEvent): boolean {
    if (!ev.target) {
      ev.target = this;
    }
    for (const fn of this.listeners.get(ev.type) ?? []) {
      fn(ev);
    }
    return !ev.defaultPrevented;
  }

  click(opts: { isTrusted?: boolean } = {}) {
    const ev = new MockEvent("click", { isTrusted: opts.isTrusted ?? true, target: this });
    this.dispatchEvent(ev);
    return ev;
  }

  attachShadow(init: { mode: "open" | "closed" }): MockShadowRoot {
    if (this.shadowRoot) {
      throw new Error("Shadow root already attached");
    }
    this.shadowRoot = new MockShadowRoot(this, init.mode);
    return this.shadowRoot;
  }

  querySelectorAll(tagOrClass: string): MockElement[] {
    const matches: MockElement[] = [];
    const visit = (node: MockElement) => {
      for (const child of node.children) {
        if (
          child.tagName.toLowerCase() === tagOrClass.toLowerCase() ||
          (tagOrClass.startsWith(".") && child.classList.contains(tagOrClass.slice(1)))
        ) {
          matches.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return matches;
  }
}

export class MockShadowRoot {
  children: MockElement[] = [];

  constructor(
    public readonly host: MockElement,
    public readonly mode: "open" | "closed",
  ) {}

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  get innerHTML(): string {
    throw new Error("innerHTML access is forbidden in security-hardened ShadowRoot");
  }

  set innerHTML(_val: string) {
    throw new Error("innerHTML assignment is forbidden in security-hardened ShadowRoot");
  }

  appendChild(child: MockElement): MockElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    this.children = this.children.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }

  contains(target: unknown): boolean {
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
    }
    return false;
  }

  querySelectorAll(tagOrClass: string): MockElement[] {
    const matches: MockElement[] = [];
    const visit = (children: MockElement[]) => {
      for (const child of children) {
        if (
          child.tagName.toLowerCase() === tagOrClass.toLowerCase() ||
          (tagOrClass.startsWith(".") && child.classList.contains(tagOrClass.slice(1)))
        ) {
          matches.push(child);
        }
        visit(child.children);
      }
    };
    visit(this.children);
    return matches;
  }

  querySelector(tagOrClass: string): MockElement | null {
    return this.querySelectorAll(tagOrClass)[0] ?? null;
  }
}

export class MockDocument {
  readonly documentElement: MockElement;
  readonly head: MockElement;
  readonly body: MockElement;
  title = "Test Page";
  activeElement: MockElement | null = null;
  private listeners = new Map<string, Array<(ev: MockEvent) => void>>();

  constructor() {
    this.documentElement = new MockElement("html", this);
    this.head = new MockElement("head", this);
    this.body = new MockElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  createElement(tagName: string): MockElement {
    return new MockElement(tagName, this);
  }

  getElementById(id: string): MockElement | null {
    const visit = (node: MockElement): MockElement | null => {
      if (node.id === id) {
        return node;
      }
      for (const child of node.children) {
        const hit = visit(child);
        if (hit) {
          return hit;
        }
      }
      return null;
    };
    return visit(this.documentElement);
  }

  querySelectorAll(tagOrClass: string): MockElement[] {
    return this.documentElement.querySelectorAll(tagOrClass);
  }

  addEventListener(type: string, fn: (ev: MockEvent) => void, _capture?: boolean) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  dispatchEvent(ev: MockEvent) {
    for (const fn of this.listeners.get(ev.type) ?? []) {
      fn(ev);
    }
  }
}
