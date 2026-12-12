import { isDeferred } from './deferred-value';

/** Diagnostic path for an own property of the value at `parent`. */
export function jsonTransportPropertyPath(parent: string, key: string): string {
  if (/^(?:0|[1-9]\d*)$/.test(key)) return `${parent}[${key}]`;
  if (/^[A-Za-z_$][\w$]*$/.test(key)) return `${parent}.${key}`;
  return `${parent}[${JSON.stringify(key)}]`;
}

/** An object awaiting validation; its location is kept for lazy paths. */
type Frame = {
  readonly o: object;
  readonly p: Frame | undefined;
  readonly k: string;
  /** Whether its children were pushed; the next pop leaves it. */
  seen: boolean;
  copy?: object;
};

/** Format a diagnostic path only when a value actually fails. */
function pathOf(frame: Frame, key?: string): string {
  const keys = key === undefined ? [] : [key];
  for (let at = frame; at.p; at = at.p) keys.push(at.k);
  let path = '$';
  for (let index = keys.length - 1; index >= 0; index -= 1) {
    path = jsonTransportPropertyPath(path, keys[index]);
  }
  return path;
}

function primitiveReason(value: unknown): string | undefined {
  switch (typeof value) {
    case 'number':
      return Number.isFinite(value)
        ? undefined
        : 'non-finite numbers are not supported';
    case 'undefined':
      return 'undefined is not supported';
    case 'bigint':
      return 'bigint is not supported';
    case 'symbol':
      return 'symbols are not supported';
    case 'function':
      return 'functions are not supported';
  }
  return undefined;
}

function objectLabel(value: object): string {
  if (value instanceof Date) return 'Date';
  if (value instanceof Map) return 'Map';
  if (value instanceof Set) return 'Set';
  const constructor = value.constructor;
  return typeof constructor === 'function' && constructor.name
    ? constructor.name
    : 'class instance';
}

const objectConstructorSource = Function.prototype.toString.call(Object);

function isForeignObjectPrototype(prototype: object): boolean {
  const constructor: unknown = Object.getOwnPropertyDescriptor(
    prototype,
    'constructor'
  )?.value;
  return (
    typeof constructor === 'function' &&
    Function.prototype.toString.call(constructor) === objectConstructorSource &&
    constructor.prototype === prototype
  );
}

function hasCustomJsonSerializer(object: object): boolean {
  for (
    let owner: object | null = object;
    owner;
    owner = Object.getPrototypeOf(owner)
  ) {
    const property = Object.getOwnPropertyDescriptor(owner, 'toJSON');
    if (property)
      return !('value' in property) || typeof property.value === 'function';
  }
  return false;
}

/**
 * Validate hydration values for JSON transport, including framework deferred values.
 */
export function validateJsonTransportValue(
  value: unknown,
  subject: string,
  hint: string
): void {
  inspectJsonTransportValue(value, subject, hint, false);
}

/** Detach plain JSON from its source as each property is checked. */
export function snapshotJsonTransportValue(
  value: unknown,
  subject: string,
  hint: string
): unknown {
  return inspectJsonTransportValue(value, subject, hint, true);
}

/** Validate descriptors in property order without invoking accessors. */
function inspectJsonTransportValue(
  value: unknown,
  subject: string,
  hint: string,
  snapshot: boolean
): unknown {
  const fail = (path: string, reason: string): never => {
    throw new TypeError(
      `[Askr] ${subject} at "${path}" is not JSON transport-safe: ${reason}. ${hint}`
    );
  };
  const stack: Frame[] = [];
  const ancestors = new Set<object>();
  let copy: unknown;
  const writeCopy = (
    parent: Frame | undefined,
    key: string,
    value: unknown
  ) => {
    if (!parent) {
      copy = value;
      return;
    }
    Object.defineProperty(parent.copy!, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  };
  const visit = (
    child: unknown,
    parent: Frame | undefined,
    key: string
  ): void => {
    const reason = primitiveReason(child);
    if (reason) fail(parent ? pathOf(parent, key) : '$', reason);
    if (child !== null && typeof child === 'object')
      stack.push({ o: child, p: parent, k: key, seen: false });
    else if (snapshot) writeCopy(parent, key, child);
  };

  visit(value, undefined, '');
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    const object = frame.o;
    if (frame.seen) {
      stack.pop();
      ancestors.delete(object);
      continue;
    }

    if (ancestors.has(object))
      fail(pathOf(frame), 'cyclic references are not supported');
    frame.seen = true;
    ancestors.add(object);

    // Deferred values carry a symbol marker; plain data has no symbols. A
    // deferred stays an ancestor while its value is walked.
    const hasSymbols = Object.getOwnPropertySymbols(object).length > 0;
    if (hasSymbols && !snapshot && isDeferred(object)) {
      if (object.state === 'fulfilled') visit(object.value, frame, 'value');
      continue;
    }

    const array = Array.isArray(object) ? (object as unknown[]) : undefined;
    if (!array) {
      const prototype = Object.getPrototypeOf(object);
      if (
        prototype !== Object.prototype &&
        prototype !== null &&
        !(snapshot && isForeignObjectPrototype(prototype))
      ) {
        fail(
          pathOf(frame),
          `${objectLabel(object)} instances are not supported; use a plain object`
        );
      }
    }
    if (hasSymbols)
      fail(pathOf(frame), 'symbol-keyed properties are not supported');
    if (snapshot && 'toJSON' in object && hasCustomJsonSerializer(object)) {
      fail(pathOf(frame), 'custom JSON serializers are not supported');
    }
    if (snapshot) {
      frame.copy = array ? [] : {};
      writeCopy(frame.p, frame.k, frame.copy);
    }

    const keys = Object.keys(object);
    // A dense array without named properties owns exactly its indices, in
    // order; anything else takes the slow path that names the offender.
    let named = false;
    let length = 0;
    if (array) {
      length = snapshot
        ? Object.getOwnPropertyDescriptor(array, 'length')!.value
        : array.length;
      if (
        keys.length !== length ||
        (length > 0 && keys[length - 1] !== String(length - 1))
      ) {
        for (let index = 0; index < length; index += 1) {
          if (!Object.prototype.hasOwnProperty.call(array, index))
            fail(
              pathOf(frame, String(index)),
              'sparse arrays are not supported'
            );
        }
        named = true;
      }
    }
    // Arrays own a non-enumerable `length`; any other hidden property fails.
    const names = Object.getOwnPropertyNames(object);
    if (names.length !== keys.length + (array ? 1 : 0)) {
      for (const name of names) {
        if (!(array && name === 'length') && !keys.includes(name))
          fail(
            pathOf(frame, name),
            'non-enumerable properties are not supported'
          );
      }
    }

    const firstChild = stack.length;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(object, key)!;
      if (!descriptor || !('value' in descriptor))
        fail(pathOf(frame, key), 'accessors are not supported');
      if (named && (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= length))
        fail(pathOf(frame, key), 'named array properties are not supported');
      visit(descriptor.value, frame, key);
    }
    // Reverse the pushed children so nested objects are also checked in
    // property order.
    for (let low = firstChild, high = stack.length - 1; low < high;) {
      const child = stack[low];
      stack[low++] = stack[high];
      stack[high--] = child;
    }
  }
  return copy;
}
